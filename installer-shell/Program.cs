using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace RikaSetup;

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
#if !RIKA_UNINSTALLER
        if (args.SequenceEqual(new[] { "--self-test" })) return Payload.SelfTest();
#endif
        if (args.SequenceEqual(new[] { "--cleanup-self-test" })) return UninstallDataFixture.Run();
        bool probe = args.SequenceEqual(new[] { "--ui-self-test" });
#if RIKA_UNINSTALLER
        string? root = null;
        if (!probe)
        {
            var exe=Environment.ProcessPath ?? "";
            if (args.Length==0 && UninstallApp.LaunchVerifiedCopy(exe)) return 0;
            if (args.Length==2 && args[0]=="--uninstall-relocated") root=UninstallApp.RelocatedRoot(exe,args[1]);
        }
        ApplicationConfiguration.Initialize();
        using var form=new SetupForm(probe,true,root);
#else
        ApplicationConfiguration.Initialize();
        using var form=new SetupForm(probe);
#endif
        Application.Run(form);
        return probe ? form.UiResult : 0;
    }
}

internal sealed class SetupForm : Form
{
    private const int WM_NCLBUTTONDOWN = 0xA1;
    private const int HTCAPTION = 0x2;
    private static readonly string APP_VERSION = Assembly.GetExecutingAssembly().GetName().Version!.ToString(3);
    private static readonly string SETUP_LABEL = Assembly.GetExecutingAssembly().GetCustomAttributes<AssemblyMetadataAttribute>()
        .FirstOrDefault(m => m.Key == "RikaSetupBuildLabel")?.Value is { Length: > 0 } label
        ? "RIKA-" + label : "RIKA Setup " + APP_VERSION;

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern nint SendMessage(nint hWnd, int msg, int wParam, int lParam);

    [DllImport("gdi32.dll")]
    private static extern nint CreateRoundRectRgn(int left, int top, int right, int bottom, int width, int height);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(nint handle);

    private readonly WebView2 _webView;
    private bool _installing;
    private ManagedInstall? _managed;
    private string? _lastInstalledDir;
    private readonly bool _probe;
    private readonly bool _uninstallOnly;
    private readonly string? _uninstallRoot;
    private string? _probeOperation;
    private bool _probeRemoveConfirmed, _probeRemoveData;
    private string? _probePickerDirectory;
    private int _probeCloseRequests;
    public int UiResult { get; private set; } = 1;


    public SetupForm(bool probe=false,bool uninstallOnly=false,string? uninstallRoot=null)
    {
        _probe=probe;
        _uninstallOnly=uninstallOnly;
        _uninstallRoot=uninstallRoot;
        if (probe) { ShowInTaskbar = false; Opacity = 0.02; }
        Text=uninstallOnly ? "RIKA 卸载程序" : SETUP_LABEL;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(860, 560);
        BackColor = Color.White;
        DoubleBuffered = true;

        try
        {
            var exeIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (exeIcon != null) Icon = exeIcon;
        }
        catch { }

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.White
        };
        Controls.Add(_webView);

        Load += async (_, _) => { ApplyWindowRegion(); await InitWebViewAsync(); };
    }

    private void ApplyWindowRegion()
    {
        if (!IsHandleCreated || Width <= 0 || Height <= 0 || WindowState == FormWindowState.Minimized) return;
        Region? next = null;
        if (WindowState == FormWindowState.Normal)
        {
            int diameter = 2 * (int)Math.Round(9 * DeviceDpi / 96.0, MidpointRounding.AwayFromZero);
            nint handle = CreateRoundRectRgn(0,0,Width + 1,Height + 1,diameter,diameter);
            if (handle == 0) return;
            try { next = Region.FromHrgn(handle); }
            finally { DeleteObject(handle); }
        }
        var previous = Region;
        Region = next;
        previous?.Dispose();
    }

    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        ApplyWindowRegion();
        if (_webView != null) SendWindowState();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (_installing) e.Cancel = true;
        base.OnFormClosing(e);
    }

    private async Task InitWebViewAsync()
    {
        try
        {
            var userDataDir = Path.Combine(Path.GetTempPath(),_probe ? "RIKA-View-Test-"+Guid.NewGuid().ToString("N") : "RikaSetupWebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            await _webView.EnsureCoreWebView2Async(env);

            var settings = _webView.CoreWebView2.Settings;
            settings.AreDefaultContextMenusEnabled = false;
            settings.AreDevToolsEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.IsZoomControlEnabled = false;
            settings.AreBrowserAcceleratorKeysEnabled = false;

            // NavigateToString has an about:blank origin but can emit a data: navigation URI.
            // Allow only this first embedded document; no links or later navigations reach the bridge.
            bool pendingEmbeddedDocument = true;
            _webView.CoreWebView2.NavigationStarting += (_, e) =>
            {
                e.Cancel = !pendingEmbeddedDocument || !(e.Uri.Equals("about:blank",StringComparison.OrdinalIgnoreCase) ||
                    e.Uri.StartsWith("data:text/html",StringComparison.OrdinalIgnoreCase));
                if (!e.Cancel) pendingEmbeddedDocument = false;
            };
            _webView.CoreWebView2.NewWindowRequested += (_, e) => e.Handled = true;
            _webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
            _webView.CoreWebView2.NavigationCompleted += async (_, e) =>
            {
                if (!e.IsSuccess) return;
                if (_probe && _uninstallOnly) await RunStandaloneUiSelfTestAsync();
                else if (_probe) await RunUiSelfTestAsync();
                else SendInitialState();
            };

            var html = ReadEmbeddedText("RikaSetup.ui.html")
                .Replace("{{SETUP_LABEL}}", System.Net.WebUtility.HtmlEncode(Text))
                .Replace("{{VERSION}}", APP_VERSION);
            _webView.NavigateToString(html);
        }
        catch (Exception ex)
        {
            if (_probe)
            {
                Console.OpenStandardError().Write(System.Text.Encoding.UTF8.GetBytes(ex.ToString()));
                Close();
                return;
            }
            MessageBox.Show(
                "初始化安装界面失败，请确认系统已安装 Microsoft Edge WebView2 Runtime。\n\n" + ex.Message,
                "RIKA 安装程序",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            Close();
        }
    }


    private async Task RunExitDialogSelfTestAsync()
    {
        var view = _webView.CoreWebView2;
        Task<string> Run(string js) => view.ExecuteScriptAsync(js);
        async Task Check(string js,string label)
        {
            var result = await Run(js);
            if (result != "true") throw new InvalidOperationException(label + ": " + result);
        }
        const string Open = "document.getElementById('cancelBtn').focus();document.getElementById('cancelBtn').click()";
        const string Centered = """
            (()=>{
              const win=document.querySelector('.win').getBoundingClientRect(),
                dialog=document.getElementById('exitDialog'), r=dialog.getBoundingClientRect();
              return dialog.matches(':modal') &&
                Math.abs((r.left+r.right)-(win.left+win.right))<2 &&
                Math.abs((r.top+r.bottom)-(win.top+win.bottom))<2 &&
                r.left>=win.left && r.right<=win.right && r.top>=win.top && r.bottom<=win.bottom &&
                document.activeElement.id==='staySetup';
            })()
            """;
        const string Stayed = """
            !document.getElementById('exitDialog').open &&
            !document.querySelector('[data-panel="4"]').hidden &&
            document.activeElement.id==='cancelBtn'
            """;
        var initialSize = ClientSize;
        await Run(Open);
        await Check(Centered,"windowed exit prompt centered, modal and initially focused on Cancel");
        using (var stream = File.Create(Path.Combine(Path.GetTempPath(),"rika-setup-exit-centered-preview.png")))
            await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
        await Run("document.getElementById('staySetup').click()");
        await Check(Stayed,"Cancel dismisses, preserves review and restores focus");

        await Run("document.getElementById('capMax').click()");
        await Task.Delay(220);
        if (WindowState != FormWindowState.Maximized) throw new InvalidOperationException("exit prompt maximize fixture failed");
        await Run(Open);
        await Check(Centered,"maximized exit prompt centered within installer");
        await view.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","""{"type":"rawKeyDown","key":"Escape","code":"Escape","windowsVirtualKeyCode":27}""");
        await view.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","""{"type":"keyUp","key":"Escape","code":"Escape","windowsVirtualKeyCode":27}""");
        await Check(Stayed,"Escape dismisses instead of closing the installer");
        await Run("document.getElementById('capMax').click()");
        await Task.Delay(220);
        if (WindowState != FormWindowState.Normal) throw new InvalidOperationException("exit prompt restore fixture failed");

        ClientSize = new Size(320,110);
        await Task.Delay(220);
        await Run(Open);
        await Check("innerWidth<400 && innerHeight<150","short exit prompt viewport");
        await Check(Centered,"short exit prompt centered and constrained to window");
        await Check("""
            (()=>{
              const el=document.getElementById('staySetup'), dialog=document.getElementById('exitDialog');
              dialog.scrollTop=dialog.scrollHeight; const r=el.getBoundingClientRect();
              return r.bottom<=innerHeight && document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)===el;
            })()
            ""","short exit prompt keeps its actions reachable");
        await Run("document.getElementById('staySetup').click()");
        await Check(Stayed,"short exit prompt cancel does not advance the wizard");
        ClientSize = initialSize;
        await Task.Delay(220);
        if (_probeCloseRequests != 0) throw new InvalidOperationException("cancel or Escape posted a close request");
        await Run(Open);
        await Run("document.getElementById('confirmExit').click()");
        await Task.Delay(100);
        if (_probeCloseRequests != 1) throw new InvalidOperationException("explicit exit must post one close request");
    }

    private async Task CheckStepLayoutAsync(int phase)
    {
        var view=_webView.CoreWebView2;
        var initialSize=ClientSize;
        var initialZoom=_webView.ZoomFactor;
        try
        {
            foreach (var sample in new[] {(860,560,1.0),(848,547,1.0),(832,547,1.0),(832,547,1.20),(640,460,1.20)})
            {
                var (w,h,zoom)=sample;
                ClientSize=new Size(w,h);
                _webView.ZoomFactor=zoom;
                await Task.Delay(125);
                var selected=phase switch {
                    1=>"#freshSetup .details-note", 2=>".eula-check", 3=>"#shortcutNote",
                    4=>"#confirmShort", 5=>"#progLog", _=>"#uninstallHelp summary"
                };
                string result=await view.ExecuteScriptAsync($$"""
                    (() => {
                      const rect=el=>el.getBoundingClientRect(), rectOf=s=>rect(document.querySelector(s));
                      const q=s=>document.querySelector(s);
                      const panel=q('.panel:not([hidden])'), r=rect(panel), stack=rectOf('.panel-stack');
                      const footer=q('.main-actions'), f=rect(footer), title=rectOf('.main-head');
                      const anchor=q({{JsonSerializer.Serialize(selected)}});
                      if (!anchor || panel.dataset.panel!=='{{phase}}' || !r.height || title.bottom>r.top+.5 ||
                          r.bottom>f.top+.5 || r.bottom>stack.bottom+.5 || f.bottom>innerHeight+.5 ||
                          getComputedStyle(panel).backgroundColor!=='rgb(255, 255, 255)' ||
                          getComputedStyle(footer).backgroundColor!=='rgb(255, 255, 255)')
                        throw new Error('panel/footer tracks overlap or expose a different backing color');
                      if (getComputedStyle(q('.side')).display!=='none' &&
                          (rectOf('.side-foot').bottom>innerHeight || rectOf('.side-foot').height>24))
                        throw new Error('sidebar build label wraps or is clipped');
                      const next=q('#nextBtn:not([hidden])') || q('#cancelBtn:not([hidden])');
                      if (next) {
                        const b=rect(next), button=document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2);
                        if (b.left<0 || b.right>innerWidth || b.bottom>innerHeight || button!==next)
                          throw new Error('footer action is clipped or covered');
                      }
                      const before=panel.scrollHeight-panel.clientHeight;
                      anchor.scrollIntoView({block:'end'});
                      const a=rect(anchor), after=rect(footer);
                      if (a.bottom>Math.min(r.bottom,f.top)+1 || a.top+1<r.top ||
                          Math.abs(after.top-f.top)>.5 || rectOf('.main-head').top!==title.top)
                        throw new Error('last content can’t be read without intersecting the footer');
                      if ({{phase}}!==3) panel.scrollTop=0;
                      const card=q('#freshSetup');
                      const below=(rect(card).bottom+r.bottom)/2;
                      return {vw:innerWidth,vh:innerHeight,ratio:devicePixelRatio,overflow:before,
                              whiteX:r.left+6,whiteY:below};
                    })()
                    """);
                if (result=="null") throw new InvalidOperationException($"Step {phase} layout failed at {w}x{h} zoom {zoom}");
                using var doc=JsonDocument.Parse(result);
                var m=doc.RootElement;
                if (!m.TryGetProperty("vw",out var vw))
                    throw new InvalidOperationException($"Step {phase} layout invalid at {w}x{h} zoom {zoom}: {result}");
                string data=$"{w}x{h} nativeDPI={DeviceDpi} css={vw.GetInt32()}x{m.GetProperty("vh").GetInt32()} ratio={m.GetProperty("ratio").GetDouble():0.###} scroll={m.GetProperty("overflow").GetInt32()}";
                Console.Out.WriteLine($"layout {phase}: {data}");
                if ((phase==1 && w==848) || (phase==3 && w==832))
                {
                    using var stream=new MemoryStream();
                    await view.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
                    stream.Position=0;
                    using var rendered=new Bitmap(stream);
                    if (phase==1)
                    {
                        int x=(int)(m.GetProperty("whiteX").GetDouble()*rendered.Width/vw.GetInt32());
                        int y=(int)(m.GetProperty("whiteY").GetDouble()*rendered.Height/m.GetProperty("vh").GetInt32());
                        if (rendered.GetPixel(x,y).ToArgb()!=Color.White.ToArgb())
                            throw new InvalidOperationException("welcome uncovered backing pixel is not white");
                    }
                    stream.Position=0;
                    string stem=phase==1 ? "welcome" : zoom>1 ? "directory-dpi" : "directory";
                    using var snapshot=File.Create(Path.Combine(Path.GetTempPath(),$"rika-layout-{stem}.png"));
                    stream.CopyTo(snapshot);
                }
            }
        }
        finally
        {
            _webView.ZoomFactor=initialZoom;
            ClientSize=initialSize;
            await Task.Delay(125);
        }
    }

    private async Task RunUiSelfTestAsync()
    {
        try
        {
            async Task Check(string expression,string label)
            {
                var result = await _webView.CoreWebView2.ExecuteScriptAsync(expression);
                if (result != "true") throw new InvalidOperationException(label + ": " + result);
            }
            await Task.Delay(250);
            await Check("document.readyState === 'complete' && innerWidth > 300 && !!document.querySelector('.win')","embedded WebView document and viewport");
            if (Region == null || Region.IsVisible(0,0) || !Region.IsVisible(9,4))
                throw new InvalidOperationException("normal window must have a physically rounded region");
            await Check(@"(()=>{
                const caps=[...document.querySelectorAll('.tb-btn')];
                const dimensions=caps.map(x=>{const r=x.getBoundingClientRect(),g=x.querySelector('svg').getBoundingClientRect();
                    return [r.width,r.height,g.width,g.height].join(',')});
                return getComputedStyle(document.querySelector('.win')).borderTopLeftRadius==='9px' &&
                    new Set(dimensions).size===1 && caps.every(b=>{const r=b.getBoundingClientRect();
                        return document.elementFromPoint(r.left+4,r.top+4)?.closest('button')===b});
            })()","equal caption glyph / hit sizing");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('capMax').click()");
            await Task.Delay(220);
            if (WindowState != FormWindowState.Maximized || Region != null)
                throw new InvalidOperationException("maximize did not use normal rectangular work area");
            await Check("document.documentElement.hasAttribute('data-maximized') && document.getElementById('capMax').getAttribute('aria-label')==='还原'","maximize renderer");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('capMax').click()");
            await Task.Delay(220);
            if (WindowState != FormWindowState.Normal || Region == null || Region.IsVisible(0,0))
                throw new InvalidOperationException("restored window lost R9");
            var fixture = new
            {
                type="init",managed=false,installDir="D:/RIKA-Installed",
                installedVersion="",canUpgrade=false,canRepair=false,requiredMiB=555,programPresent=false,
                defaultNote="D:\\RIKA 不属于正式安装，保持原样。"
            };
            SendJson(fixture);
            await Task.Delay(150);
            await Check("""
                (() => {
                  const p=document.querySelector('[data-panel="1"]');
                  return !p.hidden && !document.getElementById('freshSetup').hidden &&
                    document.getElementById('maintenanceSetup').hidden && !p.querySelector('input[type=text],button') &&
                    !p.innerText.includes('D:/') && !p.innerText.includes('D:\\');
                })()
                ""","welcome omits both path and change action");
            await CheckStepLayoutAsync(1);
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('nextBtn').click()");
            await Check("""!document.querySelector('[data-panel="2"]').hidden && document.getElementById('nextBtn').disabled""","license consent remains mandatory before installation");
            await CheckStepLayoutAsync(2);
            await _webView.CoreWebView2.ExecuteScriptAsync("""
                const box=document.getElementById('eulaBox'); box.scrollTop=box.scrollHeight;
                box.dispatchEvent(new Event('scroll'));
                """);
            await Task.Delay(3300);
            await Check("!document.getElementById('eulaCheck').disabled","license consent fixture unlocked");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('eulaCheck').click();document.getElementById('nextBtn').click();");
            await Check("""!document.querySelector('[data-panel="3"]').hidden && document.getElementById('dirInput').value==='D:/RIKA-Installed' && !document.getElementById('dirInput').readOnly""","recommended path appears on directory step, editable");
            await CheckStepLayoutAsync(3);
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('pickDirBtn').click()");
            await Task.Delay(80);
            if (_probePickerDirectory!=fixture.installDir) throw new InvalidOperationException("directory step picker did not open the existing native route");
            SendJson(new {type="dirPicked",dir="E:/Test Apps/RIKA"});
            await Task.Delay(120);
            await Check("document.getElementById('dirInput').value==='E:/Test Apps/RIKA'","native choice immediately fills directory field");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('nextBtn').click();document.getElementById('confirmEditDir').click()");
            await Check("""!document.querySelector('[data-panel="3"]').hidden && document.activeElement.id==='dirInput'""","review path edit returns to editable field");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('nextBtn').click()");
            await CheckStepLayoutAsync(4);
            await RunExitDialogSelfTestAsync();
            await _webView.CoreWebView2.ExecuteScriptAsync("for(let i=0;i<3;i++)document.getElementById('prevBtn').click()");

            SendJson(fixture with {managed=true,installedVersion="1.9.0",canUpgrade=true,programPresent=true});
            await Task.Delay(150);
            await Check("""
                !document.getElementById('maintenanceSetup').hidden &&
                !document.getElementById('maintenanceSetup').innerText.includes('D:/') &&
                document.querySelector('[value=upgrade]').checked && document.querySelector('[value=repair]').disabled
                ""","maintenance welcome hides path and still offers upgrade");
            SendJson(fixture with {managed=true,installedVersion=APP_VERSION,canRepair=true});
            await Task.Delay(150);
            await Check("document.querySelector('[value=repair]').checked && document.getElementById('installedHealth').textContent.includes('缺失') && document.getElementById('removeDataOption').hidden","repair fixture does not show the uninstall option");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.querySelector('[value=remove]').click();");
            await Check("!document.getElementById('removeDataOption').hidden && !document.getElementById('removeUserData').checked","uninstall data choice is immediately under removal and not preselected");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('nextBtn').click();");
            await Check("!document.getElementById('removeConsent').hidden && document.getElementById('nextBtn').disabled && document.getElementById('confirmEditDir').hidden","uninstall explicit opt-in and fixed maintenance path");
            using (var stream = File.Create(Path.Combine(Path.GetTempPath(),"rika-setup-r9-remove-preview.png")))
                await _webView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('removeCheck').click();document.getElementById('nextBtn').click();");
            await Task.Delay(100);
            if (_probeOperation != "remove" || !_probeRemoveConfirmed || _probeRemoveData)
                throw new InvalidOperationException("confirmed default uninstall must preserve data");
            await Check("document.getElementById('uninstallHelp').hidden","uninstall instructions are not shown during removal");
            SendJson(new {type="installError",message="mock"});
            await Task.Delay(120);
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('prevBtn').click();document.getElementById('removeUserData').click();document.querySelector('[value=repair]').click();document.querySelector('[value=remove]').click();");
            await Check("!document.getElementById('removeUserData').checked","leaving the uninstall choice clears its opt in");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('removeUserData').click();document.getElementById('nextBtn').click();document.getElementById('nextBtn').click();");
            await Check("!document.getElementById('removeDataWarning').hidden && document.getElementById('nextBtn').disabled","opt in still requires final confirmation and exposes the permanent scope");
            if (_probeRemoveData) throw new InvalidOperationException("checking data or continuing is not consent");
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('removeCheck').click();document.getElementById('nextBtn').click();");
            await Task.Delay(100);
            if (_probeOperation!="remove" || !_probeRemoveConfirmed || !_probeRemoveData)
                throw new InvalidOperationException("explicitly confirmed uninstall must forward checked scope");
            SendJson(new {type="installError",message="mock"});
            await Task.Delay(120);
            await _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('prevBtn').click()");
            SendJson(fixture);
            await Task.Delay(120);
            await _webView.CoreWebView2.ExecuteScriptAsync("for(let i=0;i<4;i++)document.getElementById('nextBtn').click()");
            await Task.Delay(100);
            if (_probeOperation != "install") throw new InvalidOperationException("fresh fixture did not reach install");
            SendJson(new {type="progress",pct=65,title="正在复制程序文件",log="D:/"+new string('x',100)+"/RIKA"});
            await Task.Delay(120);
            await CheckStepLayoutAsync(5);
            SendJson(new {type="installDone",dir=fixture.installDir});
            await Task.Delay(120);
            await Check("""
                (()=>{
                  const d=document.getElementById('uninstallHelp'), s=d.querySelector('summary');
                  s.click();
                  return !d.hidden && d.open && s.textContent==='卸载方式' && d.textContent.includes('已安装的应用') &&
                    d.textContent.includes('维护模式') && document.getElementById('doneDir').textContent==='D:/RIKA-Installed';
                })()
                ""","successful install shows discoverable Windows and maintenance uninstall instructions");
            await CheckStepLayoutAsync(6);
            Console.Out.WriteLine("PASS real WebView2 all six wizard steps, solid white canvas and disjoint scroll/footer tracks; R9, centered exit, directory-only path edit, and fixed maintenance behavior");
            UiResult = 0;
        }
        catch (Exception ex)
        {
            var bytes = System.Text.Encoding.UTF8.GetBytes(ex.ToString());
            Console.OpenStandardError().Write(bytes);
        }
        finally { Close(); }
    }

    private async Task RunStandaloneUiSelfTestAsync()
    {
        try
        {
            var view=_webView.CoreWebView2;
            async Task Check(string js,string label)
            {
                var result=await view.ExecuteScriptAsync(js);
                if (result!="true") throw new InvalidOperationException(label+": "+result);
            }
            var fixture=new {
                type="init",uninstallOnly=true,managed=false,installDir="X:/RIKA-fixture",installedVersion=APP_VERSION,
                canUpgrade=false,canRepair=false,requiredMiB=0,programPresent=false,
                defaultNote="未找到与此卸载程序匹配的 RIKA 安装。没有删除任何文件。"
            };
            SendJson(fixture);
            await Task.Delay(210);
            await Check("""
                document.title==='RIKA 卸载程序' &&
                getComputedStyle(document.querySelector('.win')).borderTopLeftRadius==='9px' &&
                document.getElementById('nextBtn').disabled &&
                document.getElementById('headTitle').textContent==='无法卸载 RIKA'
                ""","standalone R9 and unregistered state refuses removal");
            if (Region==null || Region.IsVisible(0,0)) throw new InvalidOperationException("standalone native R9 missing");

            SendJson(fixture with {managed=true,programPresent=true});
            await Task.Delay(150);
            await Check("""
                document.getElementById('headTitle').textContent==='确认卸载' &&
                !document.getElementById('removeConsent').hidden &&
                document.getElementById('nextBtn').disabled &&
                document.getElementById('prevBtn').hidden &&
                !document.getElementById('standaloneDataOption').hidden &&
                !document.getElementById('standaloneRemoveUserData').checked &&
                document.querySelector('[data-panel="1"]').hidden
                ""","standalone verified edition starts only at removal confirmation");
            await view.ExecuteScriptAsync("document.getElementById('cancelBtn').focus();document.getElementById('cancelBtn').click()");
            await Check("""
                (()=>{
                    const d=document.getElementById('exitDialog'),r=d.getBoundingClientRect();
                    return d.matches(':modal') && document.activeElement.id==='staySetup' &&
                        Math.abs(r.left+r.right-innerWidth)<2 && Math.abs(r.top+r.bottom-innerHeight)<2;
                })()
                ""","standalone uses the same centered exit prompt");
            await view.ExecuteScriptAsync("document.getElementById('staySetup').click();document.getElementById('nextBtn').click()");
            await Task.Delay(80);
            if (_probeOperation!=null || _probeCloseRequests!=0) throw new InvalidOperationException("cancel or unconfirmed removal posted native action");

            await view.ExecuteScriptAsync("document.getElementById('removeCheck').click();document.getElementById('standaloneRemoveUserData').click();");
            await Check("document.getElementById('nextBtn').disabled && !document.getElementById('removeDataWarning').hidden","changing data scope requires confirmation again");
            await view.ExecuteScriptAsync("document.getElementById('nextBtn').click()");
            await Task.Delay(80);
            if (_probeOperation!=null) throw new InvalidOperationException("changed data scope was not re-confirmed");
            await view.ExecuteScriptAsync("document.getElementById('removeCheck').click();document.getElementById('nextBtn').click()");
            await Task.Delay(100);
            if (_probeOperation!="remove" || !_probeRemoveConfirmed || !_probeRemoveData)
                throw new InvalidOperationException("confirmed standalone uninstall did not post its exact scope");
            Console.Out.WriteLine("PASS standalone RIKA WebView2/R9 and centered cancel, unregistered refusal, explicit uninstall without touching registry");
            UiResult=0;
        }
        catch (Exception ex) { Console.OpenStandardError().Write(System.Text.Encoding.UTF8.GetBytes(ex.ToString())); }
        finally { Close(); }
    }

    private static string ReadEmbeddedText(string resourceName)
    {
        var asm = Assembly.GetExecutingAssembly();
        using var stream = asm.GetManifestResourceStream(resourceName)
            ?? throw new InvalidOperationException("Missing embedded resource: " + resourceName);
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    private void SendJson(object payload)
    {
        if (IsDisposed || _webView == null) return;
        var json = JsonSerializer.Serialize(payload);
        if (InvokeRequired)
        {
            try
            {
                BeginInvoke(() =>
                {
                    if (!IsDisposed && _webView.CoreWebView2 != null)
                        _webView.CoreWebView2.PostWebMessageAsJson(json);
                });
            }
            catch { }
        }
        else if (_webView.CoreWebView2 != null)
        {
            _webView.CoreWebView2.PostWebMessageAsJson(json);
        }
    }

    private void SendInitialState()
    {
        if (_uninstallOnly)
        {
            _managed=_uninstallRoot==null ? null : UninstallApp.MatchInstalled(_uninstallRoot,Environment.ProcessPath ?? "");
            SendJson(new {
                type="init",uninstallOnly=true,managed=_managed!=null,installDir=DisplayPath(_managed?.Root ?? ""),
                requiredMiB=0,installedVersion=_managed?.Version.ToString() ?? "",
                programPresent=_managed?.ProgramPresent ?? false,canUpgrade=false,canRepair=false,
                defaultNote="未找到与此卸载程序匹配的 RIKA 安装。请从已注册的安装目录或 Windows 设置打开。没有删除任何文件。"
            });
            SendWindowState();
            return;
        }
        _managed = ManagedInstall.Detect();
        var target = _managed?.Root ?? Payload.DefaultDirectory();
        var installed = _managed?.Version;
        var package = Version.Parse(APP_VERSION);
        SendJson(new
        {
            type = "init",
            managed = _managed != null,
            installDir = DisplayPath(target),
            requiredMiB = (long)Math.Ceiling(Payload.RequiredSpace() / 1048576.0),
            installedVersion = installed?.ToString() ?? "",
            programPresent = _managed?.ProgramPresent ?? false,
            canUpgrade = installed != null && installed < package,
            canRepair = installed != null && installed == package,
            defaultNote = _managed == null && Directory.Exists(@"D:\RIKA") && !ManagedInstall.EmptyDestination(@"D:\RIKA")
                ? @"D:\RIKA 已有文件，但不属于可验证的正式安装。安装程序不会改动这个目录。" : ""
        });
        SendWindowState();
    }

    private static string DisplayPath(string p) => p.Replace('\\','/');

    private void SendWindowState() => SendJson(new {type="window",maximized = WindowState == FormWindowState.Maximized});

    private void ToggleMaximize()
    {
        if (WindowState == FormWindowState.Maximized) WindowState = FormWindowState.Normal;
        else
        {
            MaximizedBounds = Screen.FromHandle(Handle).WorkingArea;
            WindowState = FormWindowState.Maximized;
        }
        ApplyWindowRegion();
        SendWindowState();
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            var action = root.GetProperty("action").GetString() ?? "";
            if (_probe && action != "maximize")
            {
                if (action == "install")
                {
                    _probeOperation = root.GetProperty("operation").GetString();
                    _probeRemoveConfirmed = Checked(root,"removeConfirmed");
                    _probeRemoveData = Checked(root,"removeUserData");
                }
                if (action == "pickDir") _probePickerDirectory = root.GetProperty("dir").GetString();
                if (action == "close") _probeCloseRequests++;
                return;
            }

            switch (action)
            {
                case "drag":
                    ReleaseCapture();
                    SendMessage(Handle, WM_NCLBUTTONDOWN, HTCAPTION, 0);
                    break;

                case "minimize":
                    WindowState = FormWindowState.Minimized;
                    break;

                case "maximize":
                    ToggleMaximize();
                    break;

                case "close":
                    if (!_installing) Close();
                    break;

                case "pickDir":
                    {
                        if (_uninstallOnly) break;
                        var current = root.TryGetProperty("dir", out var dEl) ? dEl.GetString() : "D:\\RIKA";
                        using var dlg = new FolderBrowserDialog
                        {
                            Description = "选择 RIKA 安装目录",
                            UseDescriptionForTitle = true,
                            ShowNewFolderButton = true
                        };
                        var winPath = (current ?? "D:\\RIKA").Replace('/', '\\');
                        if (Directory.Exists(winPath)) dlg.SelectedPath = winPath;

                        if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                        {
                            var chosen = dlg.SelectedPath.TrimEnd('\\');
                            if (!chosen.EndsWith("\\RIKA", StringComparison.OrdinalIgnoreCase) &&
                                !string.Equals(Path.GetFileName(chosen), "RIKA", StringComparison.OrdinalIgnoreCase))
                            {
                                chosen = Path.Combine(chosen, "RIKA");
                            }
                            SendJson(new { type = "dirPicked", dir = chosen.Replace('\\', '/') });
                        }
                        break;
                    }

                case "install":
                    {
                        if (_installing) return;
                        var dir = (root.TryGetProperty("dir", out var dEl) ? dEl.GetString() : "D:/RIKA") ?? "D:/RIKA";
                        var desktop = !root.TryGetProperty("desktop", out var deskEl) || deskEl.GetBoolean();
                        var startMenu = !root.TryGetProperty("startMenu", out var smEl) || smEl.GetBoolean();
                        var mode = root.TryGetProperty("operation", out var modeEl) ? modeEl.GetString() : "";
                        if (mode == "remove")
                        {
                            if (!Checked(root,"removeConfirmed"))
                            {
                                SendJson(new { type="installError", message="请核对并确认卸载范围。没有删除任何文件。" });
                                break;
                            }
                            _ = RunRemoveAsync(Checked(root,"removeUserData"));
                            break;
                        }
                        if (!_uninstallOnly && (mode == "install" || mode == "upgrade" || mode == "repair"))
                            _ = RunInstallAsync(dir,mode,desktop,startMenu);
                        break;
                    }

                case "launch":
                    {
                        if (_lastInstalledDir == null) break;
                        var exe = Path.Combine(_lastInstalledDir, "RIKA.exe");
                        if (File.Exists(exe))
                        {
                            Process.Start(new ProcessStartInfo(exe)
                            {
                                UseShellExecute = true,
                                WorkingDirectory = Path.GetDirectoryName(exe) ?? ""
                            });
                        }
                        Close();
                        break;
                    }
            }
        }
        catch { }
    }

    private async Task RunInstallAsync(string rawDir, string operation, bool createDesktop, bool createStartMenu)
    {
        _installing = true;

        try
        {
            var targetDir = Payload.Target(rawDir.Trim().Replace('/', '\\'));
            await Task.Run(() =>
            {
                var actual = ManagedInstall.Detect();
                var package = Version.Parse(APP_VERSION);
                if (operation == "install" && actual != null)
                    throw new IOException("检测到已注册的 RIKA。请重新打开安装程序选择维护操作。");
                if (operation != "install" && (actual == null || _managed == null ||
                    !StringComparer.OrdinalIgnoreCase.Equals(actual.Root,targetDir) ||
                    !StringComparer.OrdinalIgnoreCase.Equals(_managed.Root,actual.Root) ||
                    (operation == "upgrade" && actual.Version >= package) ||
                    (operation == "repair" && actual.Version != package)))
                    throw new IOException("当前版本或安装目录已变化。请重新打开安装程序核对。");
                SendProgress(5, "正在检查运行中的 RIKA 进程…", "检测是否需要退出旧版本");
                CheckRunningRika(targetDir);
                SendProgress(10, "正在校验内置安装包…", "检查磁盘空间与程序文件清单");
                string receiptSha=Payload.Install(targetDir,true,actual,SendProgress);
                string exePath = Path.Combine(targetDir, "RIKA.exe");

                SendProgress(92, "正在创建快捷方式与卸载信息…", "写入开始菜单、桌面快捷方式与注册表");
                if (createDesktop)
                {
                    var deskLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "RIKA.lnk");
                    if (!CreateShortcut(deskLnk, exePath, targetDir))
                        SendProgress(94,"保留现有桌面快捷方式","已有不同目标的同名快捷方式，未覆盖");
                }
                if (createStartMenu)
                {
                    var smDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "RIKA");
                    if (!CreateShortcut(Path.Combine(smDir, "RIKA.lnk"), exePath, targetDir))
                        SendProgress(95,"保留现有开始菜单快捷方式","已有不同目标的同名快捷方式，未覆盖");
                }

                WriteUninstallerAndRegistry(targetDir,exePath,receiptSha);
                var registered=ManagedInstall.Detect();
                if (registered==null || !StringComparer.OrdinalIgnoreCase.Equals(registered.Root,targetDir) ||
                    registered.ManifestSha256!=receiptSha || !registered.HasVerifiedUninstaller)
                    throw new IOException("安装程序未能重新核对卸载登记。未清理已有的卸载记录。");
                Payload.RetireLegacy(actual);
                SendProgress(100, "安装完成", "内置安装包、主程序与应用资源校验通过");
            });

            _installing = false;
            _lastInstalledDir = targetDir;
            SendJson(new { type = "installDone", operation, dir = DisplayPath(targetDir) });
        }
        catch (Exception ex)
        {
            _installing = false;
            SendJson(new { type = "installError", message = ex.Message });
        }
    }

    private static bool Checked(JsonElement root,string key) =>
        root.TryGetProperty(key,out var value) && value.ValueKind==JsonValueKind.True;

    private async Task RunRemoveAsync(bool includeData)
    {
        _installing = true;
        try
        {
            var shown = _managed;
            var summary = await Task.Run(async () =>
            {
                var current=_uninstallOnly
                    ? (_uninstallRoot==null ? null : UninstallApp.MatchInstalled(_uninstallRoot,Environment.ProcessPath ?? ""))
                    : ManagedInstall.Detect();
                if (shown==null || current==null ||
                    !StringComparer.OrdinalIgnoreCase.Equals(shown.Root,current.Root) ||
                    !StringComparer.OrdinalIgnoreCase.Equals(shown.ManifestSha256,current.ManifestSha256))
                    throw new IOException("未找到当前已注册且可安全卸载的 RIKA。没有删除任何文件。");
                CheckRunningRika(current.Root);
                var cleanup=UninstallDataCleanup.ForCurrentUser();
                if ((includeData || cleanup.HasSharedCache) && !SharedRikaClosed())
                    throw new IOException("请先退出正在运行的 RIKA（包括免安装版），再重试卸载和清理共享数据。没有删除任何文件。");
                SendProgress(18,"正在卸载 RIKA…","仅删除安装清单中哈希匹配的程序文件");
                if (!current.UsesLegacyScript) UninstallApp.Remove(current,true);
                else
                {
                using var child = Process.Start(new ProcessStartInfo(ManagedInstall.PowerShell,Payload.UninstallCommand(current.Root))
                {
                    UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardError = true, RedirectStandardOutput = true
                }) ?? throw new IOException("未能启动卸载程序");
                var stderr = child.StandardError.ReadToEndAsync();
                var stdout = child.StandardOutput.ReadToEndAsync();
                await child.WaitForExitAsync();
                var notes = (await stderr) + (await stdout);
                if (child.ExitCode != 0)
                    throw new IOException("卸载未完整完成。请关闭 RIKA 后重试。 " + notes.Trim());
                }
                var result=SharedRikaClosed() ? cleanup.Apply(includeData) :
                    new UninstallDataCleanup.Result(0,0,0,0,includeData,SharedInUse:true);
                var message=FormatRemoveResult(result);
                SendProgress(100,"卸载完成",message);
                return message;
            });
            _managed = null;
            _lastInstalledDir = null;
            SendJson(new {type="installDone", operation="remove", cleanupSummary=summary});
        }
        catch (Exception ex) { SendJson(new {type="installError", message=ex.Message}); }
        finally { _installing = false; }
    }

    private void SendProgress(int pct, string title, string log)
    {
        SendJson(new { type = "progress", pct, title, log });
    }

    private static bool SharedRikaClosed()
    {
        try
        {
            var processes=Process.GetProcessesByName("RIKA");
            try { return processes.All(process=>process.HasExited); }
            finally { foreach (var process in processes) process.Dispose(); }
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException)
        { return false; } // If identity cannot be checked, leave shared data in place.
    }

    private static string FormatRemoveResult(UninstallDataCleanup.Result result)
    {
        if (result.SharedInUse)
            return "程序已卸载。另一个 RIKA 已启动，共享播放缓存、登录态和下载歌曲未清理。";
        var summary=$"程序已卸载。已清理 {result.CacheFiles} 个播放缓存文件。";
        summary+=result.IncludeUserData ?
            $" 移除了 {result.AuthItems} 项本地登录数据及 {result.Downloads} 首已核验的下载。设置、旧版未核验的下载及手动导入的音乐仍保留。" :
            " 登录信息、下载歌曲和设置已保留。";
        return summary + (result.ProtectedItems>0 ? " 部分文件未通过核验或正在使用，已保留。" : "");
    }

    private static void CheckRunningRika(string targetDir)
    {
        string exe = Path.Combine(targetDir, "RIKA.exe");
        foreach (var process in Process.GetProcessesByName("RIKA"))
        {
            using (process)
            {
                try
                {
                    if (string.Equals(process.MainModule?.FileName, exe, StringComparison.OrdinalIgnoreCase))
                        throw new IOException("请先退出此目录下正在运行的 RIKA，再重新安装。");
                }
                catch (System.ComponentModel.Win32Exception) { }
                catch (InvalidOperationException) { }
            }
        }
    }

    private static bool CreateShortcut(string shortcutPath, string targetExe, string workingDir)
    {
        if (!ManagedInstall.SafeTree(shortcutPath) || Directory.Exists(shortcutPath)) return false;
        var shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) return false;
        dynamic? shell = Activator.CreateInstance(shellType);
        if (shell == null) return false;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(shortcutPath)!);
            // Do not modify shortcuts to an existing portable or otherwise independent copy.
            if (File.Exists(shortcutPath))
            {
                dynamic existing = shell.CreateShortcut(shortcutPath);
                try { return string.Equals((string)existing.TargetPath,targetExe,StringComparison.OrdinalIgnoreCase); }
                finally { Marshal.FinalReleaseComObject(existing); }
            }
            string temp = Path.Combine(Path.GetDirectoryName(shortcutPath)!, ".rika-"+Guid.NewGuid().ToString("N")+".lnk");
            dynamic lnk = shell.CreateShortcut(temp);
            try
            {
                lnk.TargetPath = targetExe;
                lnk.WorkingDirectory = workingDir;
                lnk.IconLocation = targetExe + ",0";
                lnk.Description = "RIKA Music Player";
                lnk.Save();
                if (File.Exists(shortcutPath)) return false;
                File.Move(temp,shortcutPath);
                return true;
            }
            finally
            {
                Marshal.FinalReleaseComObject(lnk);
                if (File.Exists(temp)) File.Delete(temp);
            }
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    private static void WriteUninstallerAndRegistry(string targetDir,string exePath,string manifestSha)
    {
        using var key = Registry.CurrentUser.CreateSubKey(ManagedInstall.RegistryPath);
        if (key != null)
        {
            key.SetValue("DisplayName", "RIKA");
            key.SetValue("DisplayVersion", APP_VERSION);
            key.SetValue("Publisher", "RIKA");
            key.SetValue("InstallLocation", targetDir);
            key.SetValue("DisplayIcon", exePath);
            key.SetValue(ManagedInstall.ManifestRegistryValue,manifestSha);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            key.SetValue("UninstallString",ManagedInstall.RegisteredCommand(targetDir));
        }
        else throw new IOException("无法登记 RIKA 卸载程序。");
    }
}
