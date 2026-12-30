import type { Terminal } from '@xterm/xterm';
import type { AiRequest, AiResult } from './ai-panel';
import type { Studio } from './ai-studio';
import type { Job } from './jobs';
import { encodeSend } from './model';

interface ShellView { id: string; pane: HTMLElement; term: Terminal }
interface ShellJob { current?: Job; started: boolean; background: boolean; stop?: (error: Error) => void }

export function runPowerShell(view: ShellView, request: AiRequest, job: ShellJob, studio: Studio | undefined, activate: () => void): Promise<Exclude<AiResult, string>> {
  const marker = 'DALBEAR_' + request.id.replaceAll('-', '');
  const begin = marker + ':start';
  const finish = marker + ':exit:';
  const source = btoa(String.fromCharCode(...new TextEncoder().encode(request.value)));
  const command = `& { [Console]::WriteLine(); $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${source}')); Write-Host ('[AI] ' + $source) -ForegroundColor Cyan; [Console]::WriteLine('${begin}'); $global:LASTEXITCODE = 0; $ErrorActionPreference = 'Stop'; $code = 1; try { & ([scriptblock]::Create($source)) | Out-Host; $ok = $?; if ($LASTEXITCODE) { $code = $LASTEXITCODE } elseif ($ok) { $code = 0 } } catch { Write-Error -ErrorRecord $_ -ErrorAction Continue } finally { [Console]::WriteLine(); [Console]::WriteLine('${finish}' + $code) } }`;
  return new Promise((resolve, reject) => {
    let unread: ReturnType<typeof view.term.registerMarker> | undefined;
    const stream = studio?.streams.get(view.id);
    stream?.beginCommand();
    const encoder = new TextEncoder();
    let started = false;
    // A single ConPTY repaint can include more rows than the visible viewport.
    const initial = view.term.registerMarker?.(0);
    const stop = (reason?: Error) => {
      clearTimeout(timer);
      listener.dispose();
      parsed.dispose();
      initial?.dispose();
      unread?.dispose();
      job.stop = undefined;
      if (reason) reject(reason);
    };
    // ConPTY can paint multiple rows with cursor positioning and no LF between
    // markers. Scan completed logical lines, never the partially written cursor row.
    const consume = () => {
      const buffer = view.term.buffer.active;
      if (buffer.type !== 'normal') return;
      const cursor = buffer.baseY + buffer.cursorY;
      if (started && (!unread || unread.isDisposed)) {
        stop(new Error('출력 위치가 변경되어 작업 결과 수집을 중지했습니다. 탭에서 실행 상태를 확인하세요.'));
        return;
      }
      const from = unread?.line ?? (initial && !initial.isDisposed ? initial.line : Math.max(0, cursor - view.term.rows));
      if (from >= cursor) return;
      let block = '';
      const flush = () => {
        if (!block) return;
        job.current?.append(block);
        if (stream && studio?.streams.get(view.id) === stream) stream.push(encoder.encode(block), studio.rules);
      };
      let row = from;
      while (row < cursor) {
        const first = row;
        let line = '';
        do {
          const wrapped = buffer.getLine(row + 1)?.isWrapped;
          line += buffer.getLine(row)?.translateToString(!wrapped) ?? '';
          row++;
          if (!wrapped) break;
        } while (row < cursor);
        // A soft wrap can arrive before the rest of the logical line.
        if (row === cursor && buffer.getLine(row)?.isWrapped && line.length < 128) {
          row = first;
          break;
        }
        if (!started) {
          if (line === begin) {
            started = true;
            job.started = true;
            initial?.dispose();
            if (request.resultWaitMs != null) {
              // The command has started. Keep tracking it like run_command_async even
              // when the synchronous MCP client has already received its job ID.
              clearTimeout(timer);
              timer = window.setTimeout(expire, 86400000);
            }
          }
          continue;
        }
        if (line.startsWith(finish) && /^-?\d+$/.test(line.slice(finish.length))) {
          flush();
          const exitCode = Number(line.slice(finish.length));
          const { output, truncated } = job.current!.tail();
          stop();
          resolve({ message: `PowerShell 실행 완료 · 종료 코드 ${exitCode}`, exitCode, output: output.trimEnd(), truncated });
          return;
        }
        block += line + (buffer.getLine(row)?.isWrapped ? '' : '\n');
      }
      if (!started || row <= from) return;
      unread?.dispose();
      unread = view.term.registerMarker(row - cursor);
      flush();
    };
    const listener = view.term.onLineFeed(consume);
    const parsed = view.term.onWriteParsed(consume);
    const expire = () => {
      const stage = started ? '종료' : '시작';
      stop(new Error('제한 시간 내 PowerShell 명령 ' + stage + ' 미확인 · 재전송 전에 탭과 작업 상태를 확인하세요. jobId ' + job.current?.jobId));
    };
    let timer = window.setTimeout(expire, Math.max(0, request.expires - Date.now() - 500));
    job.stop = stop;
    if (view.pane.hidden || !job.background) activate();
    void window.terminal.write(view.id, encodeSend(command, 'text', 'cr')).catch(stop);
  });
}
