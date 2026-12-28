use super::*;
use windows_sys::Win32::Devices::Communication::{DCB, GetCommState, SetCommState};

fn open_serial(profile: &Value, name: &str) -> Result<serialport::COMPort> {
    let baud = number(profile, "baudRate", 50, 4_000_000)? as u32;
    let bits = match number(profile, "dataBits", 5, 8)? {
        5 => DataBits::Five,
        6 => DataBits::Six,
        7 => DataBits::Seven,
        _ => DataBits::Eight,
    };
    let parity = match profile["parity"].as_str() {
        Some("even") => Parity::Even,
        Some("odd") => Parity::Odd,
        _ => Parity::None,
    };
    let flow = match profile["flowControl"].as_str() {
        Some("hardware") => FlowControl::Hardware,
        Some("software") => FlowControl::Software,
        _ => FlowControl::None,
    };
    let stop = if profile["stopBits"] == 2 {
        StopBits::Two
    } else {
        StopBits::One
    };
    let port = serialport::new(name, baud)
        .data_bits(bits)
        .parity(parity)
        .flow_control(flow)
        .stop_bits(stop)
        .timeout(Duration::from_millis(25))
        .open_native()?;
    let parity = match profile["parity"].as_str() {
        Some("mark") => Some(3),
        Some("space") => Some(4),
        _ => None,
    };
    if profile["stopBits"] == 1.5 || parity.is_some() {
        let mut config = DCB {
            DCBlength: size_of::<DCB>() as u32,
            ..Default::default()
        };
        // serialport 열거형에 없는 Windows DCB 옵션을 열린 포트에 적용한다.
        unsafe {
            if GetCommState(port.as_raw_handle(), &mut config) == 0 {
                return Err(io::Error::last_os_error().into());
            }
            if profile["stopBits"] == 1.5 {
                config.StopBits = 1;
            }
            if let Some(parity) = parity {
                config.Parity = parity;
                config._bitfield |= 1 << 1;
            }
            if SetCommState(port.as_raw_handle(), &config) == 0 {
                return Err(io::Error::last_os_error().into());
            }
        }
    }
    Ok(port)
}

fn matching_serial_port(device: &Value, ports: &Value) -> Result<Option<String>> {
    let mut matches = ports
        .as_array()
        .unwrap()
        .iter()
        .filter(|port| &port["usbDevice"] == device);
    let path = matches.next().and_then(|port| port["path"].as_str());
    ensure!(
        matches.next().is_none(),
        "같은 USB 식별자가 여러 포트에 있습니다. 포트를 직접 선택하세요."
    );
    Ok(path.map(str::to_owned))
}

#[cfg(test)]
#[test]
fn reconnect_matches_the_same_usb_device_on_a_new_port() {
    let device = json!({"vid": 1, "pid": 2, "serialNumber": "board-a"});
    let other = json!({"vid": 1, "pid": 2, "serialNumber": "board-b"});
    let ports = json!([
        {"path":"COM3", "usbDevice":other},
        {"path":"COM7", "usbDevice":device}
    ]);
    assert_eq!(
        matching_serial_port(&device, &ports).unwrap().as_deref(),
        Some("COM7")
    );
    assert_eq!(
        matching_serial_port(&device, &json!([{"path":"COM3"}])).unwrap(),
        None
    );
    let duplicate = json!([
        {"path":"COM7", "usbDevice":device},
        {"path":"COM8", "usbDevice":device}
    ]);
    assert!(matching_serial_port(&device, &duplicate).is_err());
}

pub(super) fn run_serial(
    session: Arc<Session>,
    profile: Value,
    mut rx: mpsc::Receiver<Request>,
    ready: oneshot::Sender<Result<()>>,
) -> Result<()> {
    let device = profile.get("usbDevice");
    let initial = (|| -> Result<_> {
        let path = match device {
            Some(device) => matching_serial_port(device, &ports()?)?
                .context("저장된 USB 장치를 찾을 수 없습니다. 포트를 확인하세요.")?,
            None => string(&profile, "path", 1, 256)?.to_owned(),
        };
        Ok((open_serial(&profile, &path)?, path))
    })();
    let (mut port, mut path) = match initial {
        Ok(connection) => connection,
        Err(error) => {
            let _ = ready.send(Err(anyhow::anyhow!(error.to_string())));
            return Err(error);
        }
    };
    if session.stop.is_cancelled() {
        return Ok(());
    }
    let runtime = tokio::runtime::Handle::current();
    session.connected.store(true, Relaxed);
    emit(
        json!({"kind":"event","event":{"type":"state","id":session.id,"state":"connected","message":"연결됨","port":path}}),
    );
    let _ = ready.send(Ok(()));
    loop {
        let result = serial_io(&session, &profile, &mut port, &mut rx, &runtime);
        session.connected.store(false, Relaxed);
        if session.stop.is_cancelled() || result.is_ok() {
            return Ok(());
        }
        let Some(device) = device else {
            return result;
        };
        drop(port);
        session.state("reconnecting", "USB 장치 다시 연결 대기 중");
        loop {
            while let Ok((_, reply, _)) = rx.try_recv() {
                let _ = reply.send(Err(anyhow::anyhow!("USB 장치 연결이 끊어졌습니다.")));
            }
            let stopped = runtime.block_on(async {
                tokio::select! {
                    _ = session.stop.cancelled() => true,
                    _ = tokio::time::sleep(Duration::from_secs(1)) => false,
                }
            });
            if stopped || session.stop.is_cancelled() {
                return Ok(());
            }
            let Ok(available) = ports() else {
                continue;
            };
            let Some(next) = matching_serial_port(device, &available)? else {
                continue;
            };
            let Ok(reopened) = open_serial(&profile, &next) else {
                continue;
            };
            port = reopened;
            path = next;
            break;
        }
        if session.stop.is_cancelled() {
            return Ok(());
        }
        // 끊어지기 전에 대기하던 송신 요청을 새 연결에서 실행하지 않는다.
        session.generation.fetch_add(1, Relaxed);
        session.connected.store(true, Relaxed);
        emit(
            json!({"kind":"event","event":{"type":"state","id":session.id,"state":"connected","message":"다시 연결됨","port":path}}),
        );
    }
}

fn serial_io(
    session: &Session,
    profile: &Value,
    port: &mut serialport::COMPort,
    rx: &mut mpsc::Receiver<Request>,
    runtime: &tokio::runtime::Handle,
) -> Result<()> {
    let mut buf = [0; 32768];
    while !session.stop.is_cancelled() {
        while let Ok((operation, reply, generation)) = rx.try_recv() {
            let result = (|| -> Result<()> {
                ensure!(
                    generation == session.generation.load(Relaxed),
                    "USB 장치 연결이 변경되었습니다."
                );
                match operation {
                    Operation::Write(data) => {
                        port.write_all(&data)?;
                        if flag(profile, "localEcho")? {
                            runtime.block_on(session.output(&data, false));
                        }
                    }
                    Operation::Signals(dtr, rts, brk) => {
                        port.write_data_terminal_ready(dtr)?;
                        port.write_request_to_send(rts)?;
                        if brk {
                            port.set_break()?;
                        } else {
                            port.clear_break()?;
                        }
                    }
                    Operation::Resize(..) => {}
                }
                Ok(())
            })();
            let _ = reply.send(result);
        }
        match port.read(&mut buf) {
            Ok(n) => runtime.block_on(session.output(&buf[..n], true)),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
                ) => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}
