using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using System.Reflection;
using System.Threading.Tasks;
using Velopack;
using Velopack.Sources;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class TerminalFrame : Form {
  protected bool closing;
  protected bool customFrame;
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
  [DllImport("user32.dll")] static extern bool ReleaseCapture();
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int message, IntPtr wParam, IntPtr lParam);
  Point lastPress;
  readonly Stopwatch pressInterval = new Stopwatch();
  protected void DragCaption() {
    if (closing || IsDisposed || !customFrame || (Control.MouseButtons & MouseButtons.Left) == 0) return;
    var pt = Cursor.Position;
    var area = SystemInformation.DoubleClickSize;
    if (pressInterval.IsRunning && pressInterval.ElapsedMilliseconds <= SystemInformation.DoubleClickTime &&
        Math.Abs(pt.X - lastPress.X) <= area.Width / 2 && Math.Abs(pt.Y - lastPress.Y) <= area.Height / 2) {
      pressInterval.Reset();
      ToggleMaximize();
      return;
    }
    lastPress = pt;
    pressInterval.Restart();
    ReleaseCapture();
    // Run the system move loop on the top-level HWND, outside WebView2's event callback.
    SendMessage(Handle, 0x00A1, (IntPtr)2, (IntPtr)((pt.X & 65535) | (pt.Y << 16)));
  }
  Rectangle normalFrame;
  protected void ToggleMaximize() {
    if (WindowState == FormWindowState.Maximized) {
      WindowState = FormWindowState.Normal;
      if (!normalFrame.IsEmpty) Bounds = normalFrame;
    } else {
      normalFrame = Bounds;
      WindowState = FormWindowState.Maximized;
    }
  }
  protected override void WndProc(ref Message m) {
    if (customFrame && m.Msg == 0xA3 && m.WParam.ToInt32() == 2) { ToggleMaximize(); return; }
    // Keep the standard side, bottom and top resize borders and maximized work area.
    if (customFrame && m.Msg == 0x83 && m.WParam != IntPtr.Zero) {
      int top = Marshal.ReadInt32(m.LParam, 4), left = Marshal.ReadInt32(m.LParam);
      base.WndProc(ref m);
      int border = Math.Max(0, Marshal.ReadInt32(m.LParam) - left);
      Marshal.WriteInt32(m.LParam, 4, top + (WindowState == FormWindowState.Maximized ? border : Math.Min(4, border)));
      m.Result = IntPtr.Zero;
      return;
    }
    base.WndProc(ref m);
  }
  public void EnableCaption() {
    customFrame = true;
    SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x37);
  }
  public bool CaptionAction(string message) {
    if (!customFrame || IsDisposed) return false;
    switch (message) {
      case "\"window-drag\"": BeginInvoke(new Action(DragCaption)); break;
      case "\"window-min\"": WindowState = FormWindowState.Minimized; break;
      case "\"window-max\"": ToggleMaximize(); break;
      case "\"window-close\"": BeginInvoke(new Action(Close)); break;
      default: return false;
    }
    return true;
  }
}

class NativeHost : TerminalFrame {
  const string Origin = "https://app.dalbear.invalid/";
  readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
  readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };
  readonly MenuStrip menu = new MenuStrip { Visible = false };
  readonly ToolStripMenuItem lightTheme = new ToolStripMenuItem("일반") { Checked = true };
  readonly ToolStripMenuItem darkTheme = new ToolStripMenuItem("다크");
  readonly string root = AppDomain.CurrentDomain.BaseDirectory;
  Process backend;
  StreamWriter input;
  IntPtr job;
  bool shutdownComplete;
  bool backendExited;
  // In expanded mode the native menu occupies the top row instead of the WebView tab bar.
  sealed class WindowLight : ToolStripButton {
    readonly Color color;
    readonly string symbol;
    public readonly string LabelKey;
    public WindowLight(string label, string mark, string fill, Action action) {
      LabelKey = AccessibleName = ToolTipText = label; symbol = mark; color = ColorTranslator.FromHtml(fill);
      AutoSize = false; Size = new Size(20, 20); Margin = Padding.Empty;
      Click += delegate { action(); };
    }
    protected override void OnPaint(PaintEventArgs e) {
      float d = Math.Min(Width, Height) * .6f;
      var g = e.Graphics;
      var state = g.Save();
      g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
      using (var brush = new SolidBrush(Pressed ? ControlPaint.Dark(color) : color))
        g.FillEllipse(brush, (Width-d)/2, (Height-d)/2, d, d);
      g.Restore(state);
      if (Selected) TextRenderer.DrawText(g, symbol, Font, new Rectangle(Point.Empty, Size), Color.Black,
        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
    }
  }
  const int QuakeId = 0x4d11;
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr handle, int id, uint mods, uint key);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr handle, int id);
  bool quakeEnabled;
  Rectangle beforeQuake;
  bool quakeVisible;
  bool quakeMax;
  void ToggleQuake() {
    if (quakeVisible) {
      Bounds = beforeQuake;
      if (quakeMax) WindowState = FormWindowState.Maximized;
      quakeVisible = false;
      WindowState = FormWindowState.Minimized;
    } else {
      quakeMax = WindowState == FormWindowState.Maximized;
      WindowState = FormWindowState.Normal;
      beforeQuake = Bounds;
      var screen = Screen.FromPoint(Cursor.Position).WorkingArea;
      Bounds = new Rectangle(screen.Left, screen.Top, screen.Width, Math.Max(MinimumSize.Height,screen.Height*2/3));
      Show(); Activate(); web.Focus(); quakeVisible = true;
    }
  }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x312 && m.WParam.ToInt32() == QuakeId && !closing && Enabled) { ToggleQuake(); return; }
    base.WndProc(ref m);
  }
  async Task ConfigureFrame() {
    // Full-client DWM glass makes the GDI menu text transparent on some Windows themes.
    web.DefaultBackgroundColor = AppTheme.Background;
    await web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
      "document.addEventListener('DOMContentLoaded',()=>document.documentElement.classList.add('native-frame'))");
    EnableCaption();
  }
  bool fatal;
  string backendError = "";
  UpdateConsent update;
  UpdateDialog updateDialog;
  bool checkingUpdates;
  bool restartForUpdate;
  Task clipboardWork = Task.CompletedTask;
  static readonly string Version = Assembly.GetExecutingAssembly().GetName().Version.ToString(3);

  [STAThread]
  static void Main() {
    VelopackApp.Build().SetAutoApplyOnStartup(false).Run();
    Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
    Application.Run(new NativeHost());
  }
  NativeHost() {
    Text = "dalbearXterm"; Width = 1480; Height = 920; MinimumSize = new Size(1024, 680); BackColor = Color.White;
    Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    Controls.Add(web); Controls.Add(menu); MainMenuStrip = menu; menu.Enabled = false;
    var terminal = new ToolStripMenuItem("터미널");
    Add(terminal, "로컬 터미널 시작", "local", Keys.Control | Keys.Shift | Keys.T);
    Add(terminal, "명령 팔레트", "palette", Keys.Control | Keys.Shift | Keys.P);
    Add(terminal, "선택 복사", "copy"); Add(terminal, "붙여넣기", "paste"); Add(terminal, "클립보드…", "clipboard");
    Add(terminal, "출력 지우기", "clear"); Add(terminal, "출력 검색", "search", Keys.Control | Keys.Shift | Keys.F);
    terminal.DropDownItems.Add(new ToolStripSeparator()); terminal.DropDownItems.Add("종료", null, delegate { Close(); });
    var sessions = new ToolStripMenuItem("세션"); Add(sessions, "새 시리얼 연결", "serial", Keys.Control | Keys.Shift | Keys.N); Add(sessions, "새 SSH 연결", "ssh"); Add(sessions, "새 로컬 세션 설정…", "local-profile"); Add(sessions, "저장된 세션", "sessions"); Add(sessions, "작업 공간…", "workspaces"); Add(sessions, "현재 연결 종료", "disconnect");
    var view = new ToolStripMenuItem("보기"); Add(view, "시작 화면", "home"); Add(view, "화면 분할", "split"); Add(view, "SFTP 파일", "files"); Add(view, "터미널 설정", "display", Keys.Control | Keys.Oemcomma);
    Add(view, "집중 모드", "zen", Keys.F11);
    Add(view, "터미널 팝아웃", "pop-terminal");
    var themes = new ToolStripMenuItem("테마"); themes.DropDownItems.AddRange(new ToolStripItem[] { lightTheme, darkTheme }); view.DropDownItems.Add(themes);
    lightTheme.Click += delegate { web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "menu", action = "theme-light" })); };
    darkTheme.Click += delegate { web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "menu", action = "theme-dark" })); };
    view.DropDownItems.Add("전체 화면", null, delegate { ToggleMaximize(); });
    var tools = new ToolStripMenuItem("도구"); Add(tools, "포트 새로고침", "refresh"); Add(tools, "로그 저장 시작 / 종료", "log");
    var help = new ToolStripMenuItem("도움말");
    help.DropDownItems.Add("업데이트 확인…", null, async delegate { await CheckUpdates(true); });
    help.DropDownItems.Add("dalbearXterm 정보", null, delegate { AppTheme.ShowMessage(this, "dalbearXterm " + Version + AppTheme.T("\n시리얼 · SSH · SFTP 장비 개발 터미널"), AppTheme.T("정보")); });
    menu.MouseDown += delegate(object sender, MouseEventArgs e) {
      if (e.Button == MouseButtons.Left && menu.GetItemAt(e.Location) == null) BeginInvoke(new Action(DragCaption));
    };
    menu.Padding = new Padding(7, 2, 2, 2);
    menu.Items.AddRange(new ToolStripItem[] {
      new WindowLight("창 닫기", "×", "#ff5f57", () => BeginInvoke(new Action(Close))),
      new WindowLight("최소화", "−", "#febc2e", () => WindowState = FormWindowState.Minimized),
      new WindowLight("최대화 또는 복원", "+", "#28c840", ToggleMaximize),
      terminal, sessions, view, tools, help
    });
    Shown += async delegate {
      try {
        StartBackend();
        var data = Environment.GetEnvironmentVariable("DALBEAR_TEST_DATA") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "dalbear-xterm");
        var options = new CoreWebView2EnvironmentOptions();
        var port = Environment.GetEnvironmentVariable("DALBEAR_TEST_CDP_PORT");
        if (!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DALBEAR_TEST_DATA")) && !String.IsNullOrEmpty(port)) options.AdditionalBrowserArguments = "--remote-debugging-port=" + int.Parse(port);
        var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(data, "WebView2"), options);
        await web.EnsureCoreWebView2Async(environment);
        ApplyWebTheme();
        web.CoreWebView2.SetVirtualHostNameToFolderMapping("app.dalbear.invalid", Path.Combine(root, "web"), CoreWebView2HostResourceAccessKind.DenyCors);
        web.CoreWebView2.Settings.AreHostObjectsAllowed = false;
        web.CoreWebView2.Settings.AreDevToolsEnabled = false;
        web.CoreWebView2.Settings.IsStatusBarEnabled = false;
        web.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = false;
        web.CoreWebView2.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) { if (e.Uri != Origin + "index.html") e.Cancel = true; };
        web.CoreWebView2.NewWindowRequested += async delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e) {
          e.Handled = true;
          if (!e.IsUserInitiated || e.Uri != "about:blank" || closing) return;
          var wait = e.GetDeferral();
          var popup = new TerminalFrame { Width = 960, Height = 600, MinimumSize = new Size(420, 260), Icon = Icon, Text = "dalbearXterm" };
          var pane = new WebView2 { Dock = DockStyle.Fill };
          popup.Controls.Add(pane);
          try {
            popup.Show(this);
            await pane.EnsureCoreWebView2Async(environment);
            var child = pane.CoreWebView2;
            AppTheme.Apply(popup);
            child.WebMessageReceived += (s, a) => {
              if (a.WebMessageAsJson == "\"caption-ready\"") popup.EnableCaption();
              else popup.CaptionAction(a.WebMessageAsJson);
            };
            child.SetVirtualHostNameToFolderMapping("app.dalbear.invalid", Path.Combine(root, "web"), CoreWebView2HostResourceAccessKind.DenyCors);
            child.Settings.AreHostObjectsAllowed = false;
            child.Settings.AreDevToolsEnabled = false;
            child.Settings.AreBrowserAcceleratorKeysEnabled = false;
            child.NavigationStarting += (s, a) => { a.Cancel = a.Uri != "about:blank"; };
            child.NewWindowRequested += (s, a) => { a.Handled = true; };
            child.DownloadStarting += (s, a) => { a.Cancel = true; };
            child.PermissionRequested += (s, a) => { a.State = CoreWebView2PermissionState.Deny; };
            child.DocumentTitleChanged += (s, a) => { popup.Text = child.DocumentTitle; };
            child.WindowCloseRequested += (s, a) => popup.BeginInvoke(new Action(popup.Close));
            e.NewWindow = child;
          } catch (Exception error) {
            popup.Dispose();
            BeginInvoke(new Action(delegate { AppTheme.ShowMessage(this, error.Message, AppTheme.T("터미널 분리 실패"), MessageBoxButtons.OK, MessageBoxIcon.Error); }));
          } finally { wait.Complete(); }
        };
        web.CoreWebView2.DownloadStarting += delegate(object sender, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; };
        web.CoreWebView2.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e) {
          e.State = e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead && e.IsUserInitiated && e.Uri.StartsWith(Origin) ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        };
        web.CoreWebView2.WebMessageReceived += delegate(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
          if (e.Source != Origin + "index.html" || closing) return;
          var message = e.WebMessageAsJson;
          if (message.StartsWith("\"ui-lang:", StringComparison.Ordinal) && message.Length < 22) {
            SetLanguage(e.TryGetWebMessageAsString().Substring(8)); return;
          }
          if (CaptionAction(message)) return;
          if (message == "\"menu-hide\"" || message == "\"menu-show\"") { menu.Visible = message == "\"menu-show\""; return; }
          if (Encoding.UTF8.GetByteCount(message) > 4 * 1024 * 1024) {
            var text = message.StartsWith("\"", StringComparison.Ordinal) ? e.TryGetWebMessageAsString() : message;
            var request = json.Deserialize<Dictionary<string, object>>(text);
            object rid;
            if (request.TryGetValue("requestId", out rid))
              web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "reply", requestId = rid, ok = false, error = AppTheme.T("요청이 4 MiB를 초과했습니다.") }));
            return;
          }
          if (message.StartsWith("\"", StringComparison.Ordinal)) {
            var clipboardRequest = e.TryGetWebMessageAsString();
            // WebView2 콜백이 끝난 뒤 UI 스레드에서 Windows 클립보드에 접근한다.
            BeginInvoke(new Action(delegate { clipboardWork = HandleClipboard(clipboardWork, clipboardRequest); }));
          } else Send(message);
        };
        web.NavigationCompleted += async delegate {
          menu.Enabled = true;
          if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DALBEAR_TEST_DATA"))) { await Task.Delay(2000); if (!IsDisposed && !closing) await CheckUpdates(false); }
        };
        await ConfigureFrame();
        web.CoreWebView2.Navigate(Origin + "index.html");
      } catch (Exception error) { fatal = true; AppTheme.ShowMessage(this, error.Message, AppTheme.T("dalbearXterm 시작 실패"), MessageBoxButtons.OK, MessageBoxIcon.Error); Close(); }
    };
    FormClosing += delegate(object sender, FormClosingEventArgs e) {
      if (!shutdownComplete && !backendExited && backend != null && !backend.HasExited) {
        e.Cancel = true;
        if (!closing) { closing = true; menu.Enabled = false; web.Enabled = false; Text = AppTheme.T("dalbearXterm · 연결 정리 중"); Send("{\"kind\":\"invoke\",\"action\":\"shutdown\",\"requestId\":-1}"); }
      }
    };
    FormClosed += delegate { if (quakeEnabled) UnregisterHotKey(Handle,QuakeId); if (job != IntPtr.Zero) CloseHandle(job); web.Dispose(); if (input != null) input.Dispose(); if (backend != null) backend.Dispose(); };
    AppTheme.Apply(this);
  }
  void ApplyWebTheme() {
    web.DefaultBackgroundColor = AppTheme.Background;
    if (web.CoreWebView2 != null) web.CoreWebView2.Profile.PreferredColorScheme = AppTheme.Dark ? CoreWebView2PreferredColorScheme.Dark : CoreWebView2PreferredColorScheme.Light;
    lightTheme.Checked = !AppTheme.Dark; darkTheme.Checked = AppTheme.Dark;
  }
  Dictionary<string, string[]> labels;
  readonly Dictionary<ToolStripMenuItem, string> originalLabels = new Dictionary<ToolStripMenuItem, string>();
  void SetLanguage(string language) {
    int column = Array.IndexOf(new[] { "en", "ja", "zh-CN" }, language);
    if (labels == null && column >= 0) {
      var file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "web", "ui-text.json");
      labels = json.Deserialize<Dictionary<string, string[]>>(File.ReadAllText(file, Encoding.UTF8));
    }
    AppTheme.T = text => {
      string key = text.Trim();
      string[] values;
      return column >= 0 && labels.TryGetValue(key, out values) && column < values.Length
        ? text.Replace(key, values[column]) : text;
    };
    TranslateMenu(menu.Items);
  }
  void TranslateMenu(ToolStripItemCollection items) {
    foreach (ToolStripItem entry in items) {
      var light = entry as WindowLight;
      if (light != null) light.AccessibleName = light.ToolTipText = AppTheme.T(light.LabelKey);
      var item = entry as ToolStripMenuItem;
      if (item == null) continue;
      if (!originalLabels.ContainsKey(item)) originalLabels.Add(item, item.Text);
      item.Text = AppTheme.T(originalLabels[item]);
      TranslateMenu(item.DropDownItems);
    }
  }
  // The rest of a file prompt is an opaque remote path. SSH prompts also contain host and key data.
  string PromptText(Dictionary<string, object> options) {
    string message = Option(options, "message");
    var lines = message.Split('\n');
    lines[0] = AppTheme.T(lines[0]);
    if (Option(options, "title").StartsWith("SSH ", StringComparison.Ordinal)) {
      for (int i = 3; i < lines.Length; ++i) {
        int end = lines[i].IndexOf(':') + 1;
        if (end > 0) lines[i] = AppTheme.T(lines[i].Substring(0, end)) + lines[i].Substring(end);
      }
    }
    return String.Join("\n", lines);
  }
  void UpdateState(string status) {
    if (!closing && !IsDisposed && web.CoreWebView2 != null)
      web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "update-state", status = AppTheme.T("실행 v") + Version + " · " + status }));
  }
  async Task CheckUpdates(bool manual) {
    if (checkingUpdates || closing) return;
    if (updateDialog != null && !updateDialog.IsDisposed) { updateDialog.Show(); updateDialog.BringToFront(); return; }
    checkingUpdates = true;
    UpdateState(AppTheme.T("확인 중"));
    try {
      var manager = new UpdateManager(new GithubSource("https://github.com/murse2000/dalbearXterm", null, false));
      if (!manager.IsInstalled) {
        UpdateState(AppTheme.T("개발 빌드"));
        if (manual) AppTheme.ShowMessage(this, AppTheme.T("GitHub 릴리즈의 설치 파일 또는 Portable.zip으로 실행하면 업데이트를 사용할 수 있습니다."), AppTheme.T("업데이트 확인"));
        return;
      }
      update = new UpdateConsent(new GithubUpdater(manager)); await update.CheckAsync();
      if (IsDisposed || closing) return;
      if (update.Candidate == null) { UpdateState(AppTheme.T("최신 버전")); if (manual) AppTheme.ShowMessage(this, AppTheme.T("현재 최신 버전입니다. (") + Version + ")", AppTheme.T("업데이트 확인")); return; }
      var target = "v" + update.Candidate.TargetFullRelease.Version + " · ";
      UpdateState(target + AppTheme.T("다운로드 대기"));
      updateDialog = new UpdateDialog(update, delegate { restartForUpdate = true; Close(); }, state => UpdateState(target + state)); updateDialog.Icon = Icon; updateDialog.Show(this);
    } catch (Exception error) { UpdateState(AppTheme.T("확인 실패")); if (manual && !IsDisposed && !closing) AppTheme.ShowMessage(this, AppTheme.T("업데이트를 확인하지 못했습니다.\n") + error.Message, AppTheme.T("업데이트 확인"), MessageBoxButtons.OK, MessageBoxIcon.Warning); }
    finally { checkingUpdates = false; }
  }
  void Add(ToolStripMenuItem parent, string label, string action, Keys shortcut = Keys.None) {
    var item = new ToolStripMenuItem(label); item.ShortcutKeys = shortcut;
    item.Click += delegate { if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "menu", action = action })); };
    parent.DropDownItems.Add(item);
  }
  DateTime lastRestart=DateTime.MinValue;
  void BackendStopped(Process stopped) {
    if (backend!=stopped || shutdownComplete || IsDisposed) return;
    backendExited=true;
    if(transfers.Count>0) TransferProgress(null);
    if (closing || fatal) { Close(); return; }
    web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {kind="backend-reset",ready=false}));
    if ((DateTime.UtcNow-lastRestart).TotalSeconds<30) {
      AppTheme.ShowMessage(this,AppTheme.T("통신 프로세스가 반복 종료되었습니다. 작업 내용을 복사한 후 앱을 다시 실행하세요."),AppTheme.T("연결 종료"));
      return;
    }
    lastRestart=DateTime.UtcNow;
    if (job!=IntPtr.Zero) { CloseHandle(job); job=IntPtr.Zero; }
    stopped.Dispose(); backendError="";
    try { StartBackend(); backendExited=false; }
    catch(Exception e) { backendExited=true; backendError=e.Message; }
    web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {kind="backend-reset",ready=!backendExited}));
  }
  void StartBackend() {
    job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new Win32Exception();
    var limits = new JobLimits(); limits.Basic.LimitFlags = 0x2000;
    if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits))) throw new Win32Exception();
    backend = new Process { EnableRaisingEvents = true, StartInfo = new ProcessStartInfo {
      FileName = Path.Combine(root, "dalbear-backend.exe"), WorkingDirectory = root,
      UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
      StandardOutputEncoding = new UTF8Encoding(false), StandardErrorEncoding = new UTF8Encoding(false)
    } };
    var currentBackend=backend;
    backend.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
      if (e.Data == null || IsDisposed) return;
      BeginInvoke(new Action(delegate { if (backend==currentBackend) Receive(e.Data); }));
    };
    backend.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) { backendError += e.Data + "\n"; if (backendError.Length > 3000) backendError = backendError.Substring(backendError.Length - 3000); } };
    backend.Exited += delegate {
      if (IsDisposed || shutdownComplete) return;
      BeginInvoke(new Action(delegate { BackendStopped(currentBackend); }));
    };
    backend.Start();
    if (!AssignProcessToJobObject(job, backend.Handle)) { backend.Kill(); throw new Win32Exception(); }
    input = new StreamWriter(backend.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };
    backend.BeginOutputReadLine(); backend.BeginErrorReadLine();
  }
  void Send(string message) {
    if (backend != null && !backend.HasExited) { try { input.WriteLine(message); } catch (IOException) { } }
  }
  async Task HandleClipboard(Task previous, string message) {
    await previous;
    if (closing || IsDisposed) return;
    Dictionary<string, object> request;
    try { request = json.Deserialize<Dictionary<string, object>>(message); }
    catch (ArgumentException) { return; }
    catch (InvalidOperationException) { return; }
    object id, action, body;
    if (request == null || !request.TryGetValue("requestId", out id) || !(id is int) || !request.TryGetValue("action", out action)) return;
    try {
      Func<string> operation;
      if (Equals(action,"quake")) {
        bool enable = request.TryGetValue("body",out body) && Equals(body,true);
        if (enable && !quakeEnabled && !RegisterHotKey(Handle,QuakeId,0x4002,0xC0)) throw new InvalidOperationException(AppTheme.T("Ctrl+백틱을 다른 앱이 사용하고 있습니다."));
        if (!enable && quakeEnabled) UnregisterHotKey(Handle,QuakeId);
        quakeEnabled=enable;
        operation=()=>enable?"on":"off";
      } else if (Equals(action,"reveal") && request.TryGetValue("body",out body) && body is string) {
        var path=(string)body;
        if (!System.Text.RegularExpressions.Regex.IsMatch(path,@"^[a-zA-Z]:[\\/]") || path.Contains("\"") || path.IndexOfAny(Path.GetInvalidPathChars())>=0)
          throw new InvalidOperationException(AppTheme.T("로컬 절대 경로가 필요합니다."));
        path=Path.GetFullPath(path);
        if (!File.Exists(path) && !Directory.Exists(path)) throw new InvalidOperationException(AppTheme.T("경로를 찾을 수 없습니다."));
        operation=()=>{ Process.Start(new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe"),"/select,\""+path+"\""){UseShellExecute=false}); return null; };
      } else if (Equals(action, "clipboard-read")) {
        operation = () => Clipboard.GetText(TextDataFormat.UnicodeText);
      } else if (Equals(action, "clipboard-write") && request.TryGetValue("body", out body) && body is string) {
        var text = (string)body;
        if (text.Length == 0) throw new InvalidOperationException(AppTheme.T("복사할 텍스트가 없습니다."));
        operation = () => { Clipboard.SetDataObject(new DataObject(DataFormats.UnicodeText, text), true, 2, 20); return null; };
      } else throw new InvalidOperationException(AppTheme.T("지원하지 않는 클립보드 요청입니다."));
      string result;
      try { result = operation(); }
      catch (ExternalException) {
        // 다른 앱의 클립보드 잠금이 풀릴 때까지 UI 스레드를 막지 않는다.
        await Task.Delay(120);
        if (closing || IsDisposed) return;
        result = operation();
      }
      web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "reply", requestId = id, ok = true, value = result }));
    } catch (ExternalException) {
      web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "reply", requestId = id, ok = false, error = AppTheme.T("클립보드가 사용 중입니다. 다시 시도하세요.") }));
    } catch (InvalidOperationException error) {
      web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { kind = "reply", requestId = id, ok = false, error = error.Message }));
    }
  }
  string Option(Dictionary<string, object> options, string name) { object value; return options.TryGetValue(name, out value) ? Convert.ToString(value) : ""; }
  [ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
  class TaskbarObject {}
  [ComImport, Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ITaskbarList3 {
    void HrInit(); void AddTab(IntPtr w); void DeleteTab(IntPtr w); void ActivateTab(IntPtr w);
    void SetActiveAlt(IntPtr w); void MarkFullscreenWindow(IntPtr w,bool full);
    void SetProgressValue(IntPtr w,ulong value,ulong total); void SetProgressState(IntPtr w,uint state);
  }
  ITaskbarList3 progressBar;
  readonly Dictionary<string,double> transfers=new Dictionary<string,double>();
  void TransferProgress(Dictionary<string,object> data) {
    try {
      if(data==null) transfers.Clear();
      else {
        string key=Convert.ToString(data["transferId"]);
        if(Equals(data["state"],"running")) transfers[key]=Math.Min(1,Convert.ToDouble(data["bytes"])/Math.Max(1,Convert.ToDouble(data["total"])));
        else transfers.Remove(key);
      }
      if(progressBar==null) { progressBar=(ITaskbarList3)new TaskbarObject(); progressBar.HrInit(); }
      if(transfers.Count==0) progressBar.SetProgressState(Handle,0);
      else {
        double sum=0; foreach(double v in transfers.Values) sum+=v;
        progressBar.SetProgressState(Handle,2);
        progressBar.SetProgressValue(Handle,(ulong)(1000*sum/transfers.Count),1000);
      }
    } catch(Exception e) when (e is COMException || e is InvalidCastException || e is TypeLoadException) {
      // Optional shell integration must never block transfers or app shutdown.
      progressBar=null;
    }
  }
  void Receive(string message) {
    if (IsDisposed) return;
    try {
      var body = json.Deserialize<Dictionary<string, object>>(message);
      var kind = Convert.ToString(body["kind"]);
      if(kind=="event" && body["event"] is Dictionary<string,object> transfer && Equals(transfer["type"],"transfer")) TransferProgress(transfer);
      if (kind == "theme") {
        AppTheme.Set(Convert.ToString(body["theme"])); ApplyWebTheme();
        if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsJson(message);
      } else if (kind == "dialog") {
        var options = (Dictionary<string, object>)body["options"]; var method = Convert.ToString(body["method"]); object result = null;
        if (closing) result = method == "confirm" ? (object)false : null;
        else if (method == "confirm") result = AppTheme.ShowMessage(this, PromptText(options), AppTheme.T(Option(options, "title")), MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        else if (method == "open") { using (var choice = new OpenFileDialog { Title = AppTheme.T(Option(options, "title")), InitialDirectory = Option(options, "directory"), CheckFileExists = true }) if (choice.ShowDialog(this) == DialogResult.OK) result = choice.FileName; }
        else if (method == "save") { using (var choice = new SaveFileDialog { Title = AppTheme.T(Option(options, "title")), FileName = Option(options, "name"), OverwritePrompt = true }) if (choice.ShowDialog(this) == DialogResult.OK) result = choice.FileName; }
        Send(json.Serialize(new { kind = "dialog-reply", dialogId = body["dialogId"], result = result }));
      } else if (kind == "reply" && closing && Convert.ToInt32(body["requestId"]) == -1) {
        // 로그·전송 정리 응답을 받은 뒤 소유한 작업 개체를 함께 종료한다.
        if (!(bool)body["ok"]) AppTheme.ShowMessage(this, Convert.ToString(body["error"]), AppTheme.T("연결 정리 오류"), MessageBoxButtons.OK, MessageBoxIcon.Error);
        shutdownComplete = true;
        if (restartForUpdate && (bool)body["ok"]) update.ApplyAfterShutdown();
        Close();
      } else if (kind == "fatal") { fatal = true; AppTheme.ShowMessage(this, Convert.ToString(body["message"]), AppTheme.T("시작 실패"), MessageBoxButtons.OK, MessageBoxIcon.Error); }
      else if (web.CoreWebView2 != null && !closing) web.CoreWebView2.PostWebMessageAsJson(message);
    } catch (Exception error) { fatal = true; AppTheme.ShowMessage(this, error.Message, AppTheme.T("앱 통신 오류"), MessageBoxButtons.OK, MessageBoxIcon.Error); Close(); }
  }
  // 창이 비정상 종료되어도 소유한 통신·셸 프로세스가 남지 않게 한다.
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
  [StructLayout(LayoutKind.Sequential)] struct JobLimits { public BasicLimits Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int type, ref JobLimits limits, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
}
