using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

static class AppTheme {
  public static Func<string, string> T = text => text;
  public static bool Dark { get; private set; }
  public static Color Background { get { return ColorTranslator.FromHtml(Dark ? "#25262a" : "#f3f3f5"); } }
  public static Color Foreground { get { return ColorTranslator.FromHtml(Dark ? "#f2f2f5" : "#202024"); } }
  static Color Surface { get { return ColorTranslator.FromHtml(Dark ? "#323237" : "#ffffff"); } }
  static Color Border { get { return ColorTranslator.FromHtml(Dark ? "#49494f" : "#d4d4d8"); } }
  static Color Hover { get { return ColorTranslator.FromHtml(Dark ? "#23446b" : "#dbeaff"); } }
  public static void Set(string theme) {
    Dark = theme == "dark";
    ToolStripManager.Renderer = new ToolStripProfessionalRenderer(new MenuColors());
    foreach (Form form in Application.OpenForms) Apply(form);
  }
  public static void Apply(Form form) {
    ApplyControl(form);
    // 지원하는 Windows에서는 제목 표시줄도 앱의 선택과 일치시킨다.
    int dark = Dark ? 1 : 0, background = ColorTranslator.ToWin32(Background), foreground = ColorTranslator.ToWin32(Foreground);
    DwmSetWindowAttribute(form.Handle, 20, ref dark, 4);
    DwmSetWindowAttribute(form.Handle, 35, ref background, 4);
    DwmSetWindowAttribute(form.Handle, 36, ref foreground, 4);
    form.Invalidate(true);
  }
  static void ApplyControl(Control control) {
    control.BackColor = control is TextBoxBase ? Surface : Background; control.ForeColor = Foreground;
    var button = control as Button;
    if (button != null) {
      button.BackColor = Surface;
      button.UseVisualStyleBackColor = false; button.FlatStyle = FlatStyle.Flat;
      button.FlatAppearance.BorderColor = Border; button.FlatAppearance.MouseOverBackColor = Hover; button.FlatAppearance.MouseDownBackColor = Hover;
    }
    if (control is TextBoxBase && ((TextBoxBase)control).ReadOnly)
      ((TextBoxBase)control).BorderStyle = BorderStyle.None;
    var bar = control as ProgressBar;
    if (bar != null) { SetWindowTheme(bar.Handle, "", ""); bar.ForeColor = ColorTranslator.FromHtml(Dark ? "#77b9ff" : "#0866d4"); }
    var strip = control as ToolStrip;
    if (strip != null) { strip.Renderer = ToolStripManager.Renderer; ApplyItems(strip.Items); }
    foreach (Control child in control.Controls) ApplyControl(child);
  }
  static void ApplyItems(ToolStripItemCollection items) {
    foreach (ToolStripItem item in items) {
      item.BackColor = Background; item.ForeColor = Foreground;
      var menu = item as ToolStripMenuItem;
      if (menu != null) { menu.DropDown.BackColor = Background; menu.DropDown.ForeColor = Foreground; menu.DropDown.Renderer = ToolStripManager.Renderer; ApplyItems(menu.DropDownItems); }
    }
  }
  sealed class MenuColors : ProfessionalColorTable {
    public override Color MenuStripGradientBegin { get { return Background; } }
    public override Color MenuStripGradientEnd { get { return Background; } }
    public override Color ToolStripDropDownBackground { get { return Background; } }
    public override Color ImageMarginGradientBegin { get { return Background; } }
    public override Color ImageMarginGradientMiddle { get { return Background; } }
    public override Color ImageMarginGradientEnd { get { return Background; } }
    public override Color MenuItemSelected { get { return Hover; } }
    public override Color MenuItemSelectedGradientBegin { get { return Hover; } }
    public override Color MenuItemSelectedGradientEnd { get { return Hover; } }
    public override Color MenuItemPressedGradientBegin { get { return Hover; } }
    public override Color MenuItemPressedGradientMiddle { get { return Hover; } }
    public override Color MenuItemPressedGradientEnd { get { return Hover; } }
    public override Color MenuItemBorder { get { return Color.Transparent; } }
    public override Color MenuBorder { get { return Border; } }
    public override Color SeparatorDark { get { return Border; } }
    public override Color SeparatorLight { get { return Background; } }
    public override Color CheckBackground { get { return Hover; } }
    public override Color CheckSelectedBackground { get { return Hover; } }
    public override Color CheckPressedBackground { get { return Hover; } }
  }
  // App-owned sheets keep native keyboard handling and a draggable caption.
  public static void Sheet(Form form) {
    var size = form.ClientSize;
    form.FormBorderStyle = FormBorderStyle.None;
    int h = Math.Max(36, form.Font.Height + 17);
    form.ClientSize = new Size(size.Width, size.Height + h);
    var caption = new Label { Dock = DockStyle.Top, Height = h, Text = form.Text,
      TextAlign = ContentAlignment.MiddleCenter, Font = new Font(form.Font, FontStyle.Bold), AutoEllipsis = true };
    var close = new Button { AccessibleName = AppTheme.T("닫기"), TabStop = false, Size = new Size(28,28), Location = new Point(6,(h-28)/2) };
    close.Paint += delegate(object sender, PaintEventArgs e) {
      e.Graphics.Clear(Background);
      e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
      using (var b = new SolidBrush(Color.FromArgb(255,95,87))) e.Graphics.FillEllipse(b,8,8,12,12);
      if (close.ClientRectangle.Contains(close.PointToClient(Cursor.Position))) {
        e.Graphics.DrawLine(Pens.Maroon,12,12,16,16); e.Graphics.DrawLine(Pens.Maroon,12,16,16,12);
      }
    };
    close.Click += delegate { form.Close(); };
    caption.MouseDown += delegate(object sender, MouseEventArgs e) {
      if (e.Button == MouseButtons.Left) { ReleaseCapture(); SendMessage(form.Handle,0xA1,new IntPtr(2),IntPtr.Zero); }
    };
    caption.Controls.Add(close); form.Controls.Add(caption);
    form.Paint += delegate(object sender, PaintEventArgs e) {
      using (var pen = new Pen(Border)) e.Graphics.DrawRectangle(pen,0,0,form.ClientSize.Width-1,form.ClientSize.Height-1);
    };
    form.Padding = new Padding(1);
    int round = 2;
    DwmSetWindowAttribute(form.Handle,33,ref round,4);
  }
  [DllImport("user32.dll")] static extern bool ReleaseCapture();
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window,int message,IntPtr wParam,IntPtr lParam);
  public static DialogResult ShowMessage(IWin32Window owner, string text, string title, MessageBoxButtons buttons = MessageBoxButtons.OK, MessageBoxIcon icon = MessageBoxIcon.None, MessageBoxDefaultButton defaultButton = MessageBoxDefaultButton.Button1) {
    using (var form = new Form { Text = title, Font = new Font("Malgun Gothic", 10F), FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, StartPosition = FormStartPosition.CenterParent, ShowInTaskbar = false }) {
      var ownerForm = owner as Form;
      form.Icon = icon == MessageBoxIcon.Warning ? SystemIcons.Warning : icon == MessageBoxIcon.Error ? SystemIcons.Error : ownerForm == null ? SystemIcons.Information : ownerForm.Icon;
      var height = TextRenderer.MeasureText(text, form.Font, new Size(540, 0), TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl).Height;
      form.ClientSize = new Size(580, Math.Max(150, Math.Min(520, height + 100)));
      var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2, Padding = new Padding(16) };
      layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
      layout.Controls.Add(new TextBox { Text = text.Replace("\r\n", "\n").Replace("\n", Environment.NewLine), Multiline = true, ReadOnly = true, BorderStyle = BorderStyle.None, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 12) });
      var footer = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft, Margin = new Padding(0) };
      var cancel = new Button { Text = buttons == MessageBoxButtons.YesNo ? AppTheme.T("아니요") : AppTheme.T("확인"), DialogResult = buttons == MessageBoxButtons.YesNo ? DialogResult.No : DialogResult.OK, AutoSize = true, MinimumSize = new Size(80, 30) };
      footer.Controls.Add(cancel); form.CancelButton = cancel; form.AcceptButton = cancel;
      if (buttons == MessageBoxButtons.YesNo) {
        var yes = new Button { Text = AppTheme.T("예"), DialogResult = DialogResult.Yes, AutoSize = true, MinimumSize = new Size(80, 30) }; footer.Controls.Add(yes);
        if (defaultButton != MessageBoxDefaultButton.Button2) form.AcceptButton = yes;
      }
      layout.Controls.Add(footer); form.Controls.Add(layout); Sheet(form); Apply(form); form.ActiveControl = (Control)form.AcceptButton;
      return form.ShowDialog(owner);
    }
  }
  [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
  [DllImport("uxtheme.dll", CharSet = CharSet.Unicode)] static extern int SetWindowTheme(IntPtr window, string app, string list);
}
