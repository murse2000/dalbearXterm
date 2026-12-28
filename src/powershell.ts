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
    const stop = (reason?: Error) => {
      clearTimeout(timer);
      listener.dispose();
      unread?.dispose();
      job.stop = undefined;
      if (reason) reject(reason);
    };
    const listener = view.term.onLineFeed(() => {
      const buffer = view.term.buffer.active;
      const last = buffer.baseY + buffer.cursorY - 1;
      let first = last;
      let line = buffer.getLine(last)?.translateToString(true) ?? '';
      while (first > 0 && buffer.getLine(first)?.isWrapped && line.length < 100) {
        line = (buffer.getLine(--first)?.translateToString(false) ?? '') + line;
      }
      const finished = started && line.startsWith(finish) && /^-?\d+$/.test(line.slice(finish.length));
      // ConPTY는 여러 행을 그린 뒤 한 번만 줄바꿈할 수 있다. 읽지 않은 완성 행만 가져온다.
      if (started && unread && buffer.type === 'normal') {
        const end = finished ? first : last + 1;
        const from = Math.max(0, unread.line);
        if (end > from) {
          let block = '';
          for (let row = from; row < end; row++) {
            const wrapped = buffer.getLine(row + 1)?.isWrapped;
            block += (buffer.getLine(row)?.translateToString(!wrapped) ?? '') + (wrapped ? '' : '\n');
          }
          unread.dispose();
          unread = view.term.registerMarker(end - last - 1);
          job.current?.append(block);
          if (stream && studio?.streams.get(view.id) === stream) stream.push(encoder.encode(block), studio.rules);
        }
      }
      if (line === begin && !started) {
        started = true;
        job.started = true;
        unread = view.term.registerMarker();
      } else if (finished) {
        const exitCode = Number(line.slice(finish.length));
        const { output, truncated } = job.current!.tail();
        stop();
        resolve({ message: `PowerShell 실행 완료 · 종료 코드 ${exitCode}`, exitCode, output: output.trimEnd(), truncated });
      }
    });
    const timer = window.setTimeout(() => {
      stop(new Error('제한 시간에 PowerShell 명령 완료를 확인하지 못했습니다. 실행 여부를 해당 탭에서 확인하세요.'));
    }, Math.max(0, request.expires - Date.now() - 500));
    job.stop = stop;
    if (view.pane.hidden || !job.background) activate();
    void window.terminal.write(view.id, encodeSend(command, 'text', 'cr')).catch(stop);
  });
}
