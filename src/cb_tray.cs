using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Shell;
using System.Windows.Threading;
using Microsoft.Win32;
using Forms = System.Windows.Forms;
using MediaColor = System.Windows.Media.Color;
using MediaSolidBrush = System.Windows.Media.SolidColorBrush;
using MediaFontFamily = System.Windows.Media.FontFamily;
using MediaPoint = System.Windows.Point;
using WpfRect = System.Windows.Shapes.Rectangle;
using IOPath = System.IO.Path;

namespace CBSwitchTray
{
    public class ProfileRow
    {
        public string id { get; set; }
        public string name { get; set; }
        public bool active { get; set; }
        public bool loggedIn { get; set; }
        public string blockedReason { get; set; }
        public string[] conflictWith { get; set; }
        public bool balanceOk { get; set; }
        public double? balance { get; set; }
        public string balanceStatus { get; set; }
        public string balanceError { get; set; }
        public string severity { get; set; }
        public bool low { get; set; }
        public bool stale { get; set; }
        public long sampledAt { get; set; }
        public bool signinEnabled { get; set; }
        public bool todaySigned { get; set; }
        public int? streakDays { get; set; }
        public bool signinPending { get; set; }
        public bool signinError { get; set; }
        public string signinResult { get; set; }
    }

    public class StatusPayload
    {
        public bool ok { get; set; }
        public string active { get; set; }
        public double? total { get; set; }
        public long revision { get; set; }
        public long updatedAt { get; set; }
        public bool fromCache { get; set; }
        public string signinMode { get; set; }
        public string theme { get; set; }
        public int refreshMinutes { get; set; }
        public int counted { get; set; }
        public int linked { get; set; }
        public int signed { get; set; }
        public double threshold { get; set; }
        public string error { get; set; }
        public ProfileRow[] profiles { get; set; }
    }

    public class SwitchResult
    {
        public bool ok { get; set; }
        public string active { get; set; }
        public string name { get; set; }
        public string[] conflictWith { get; set; }
        public bool loggedIn { get; set; }
        public string error { get; set; }
    }

    public class TrayConfig
    {
        public string signinMode { get; set; }
        public string autoSigninDir { get; set; }
        public string nodeExe { get; set; }
    }

    public static class GlassNative
    {
        private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWA_SYSTEMBACKDROP_TYPE = 38;
        private const int DWMWCP_ROUND = 2;
        private const int DWMSBT_NONE = 1;
        private const int DWMSBT_TRANSIENTWINDOW = 3; // Acrylic transient popover

        [StructLayout(LayoutKind.Sequential)]
        private struct MARGINS
        {
            public int Left;
            public int Right;
            public int Top;
            public int Bottom;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS pMarInset);

        public static bool IsWin11OrLater()
        {
            try
            {
                using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion", false))
                {
                    if (key != null)
                    {
                        string buildStr = key.GetValue("CurrentBuildNumber") as string;
                        int build;
                        if (int.TryParse(buildStr, out build)) return build >= 22000;
                    }
                }
            }
            catch { }
            return false;
        }

        public static bool CanUseGlass()
        {
            if (SystemParameters.HighContrast) return false;
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", false))
                {
                    if (key != null)
                    {
                        object v = key.GetValue("EnableTransparency");
                        if (v is int) return ((int)v) != 0;
                    }
                }
            }
            catch { }
            return true;
        }

        public static bool AnimationsEnabled()
        {
            try { return SystemParameters.ClientAreaAnimation; }
            catch { return true; }
        }

        public static bool ApplyWin11Acrylic(Window win, bool isLight, bool enableGlass)
        {
            if (win == null || !IsWin11OrLater()) return false;
            try
            {
                var helper = new WindowInteropHelper(win);
                IntPtr hwnd = helper.Handle;
                if (hwnd == IntPtr.Zero) return false;

                var src = HwndSource.FromHwnd(hwnd);
                if (src != null && src.CompositionTarget != null)
                {
                    src.CompositionTarget.BackgroundColor = Colors.Transparent;
                }

                var margins = new MARGINS { Left = -1, Right = -1, Top = -1, Bottom = -1 };
                DwmExtendFrameIntoClientArea(hwnd, ref margins);

                int dark = isLight ? 0 : 1;
                DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int));

                int corner = DWMWCP_ROUND;
                DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));

                int backdrop = enableGlass ? DWMSBT_TRANSIENTWINDOW : DWMSBT_NONE;
                int hr = DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, ref backdrop, sizeof(int));
                return hr == 0;
            }
            catch { return false; }
        }
    }

    public static class Palette
    {
        public static bool IsLight { get; private set; }

        // Cool-Bone (冷骨) architectural palette distilled from Apple HIG restraint & WCAG AA (>= 5.3:1).
        // Liquid Glass uses Regular translucent fill over Win11 Acrylic with opaque fallback when disabled.
        public static MediaColor Surface;
        public static MediaColor SurfaceGlass;
        public static MediaColor RowActive;
        public static MediaColor RowActiveGlass;
        public static MediaColor RowHover;
        public static MediaColor RowHoverGlass;
        public static MediaColor RowActiveHover;
        public static MediaColor RowErrorHover;
        public static MediaColor Hairline;
        public static MediaColor GlassRimTop;
        public static MediaColor GlassRimMid;
        public static MediaColor GlassRimBottom;
        public static MediaColor SheenColor;
        public static MediaColor RippleColor;
        public static MediaColor Ink;
        public static MediaColor InkSecondary;
        public static MediaColor Muted;
        public static MediaColor Subtle;
        public static MediaColor Accent;
        public static MediaColor AccentHover;
        public static MediaColor Amber;
        public static MediaColor Crimson;
        public static MediaColor ShadowColor;
        public static double ShadowOpacity;

        // Option A (Claude desktop/web editorial pairing):
        // Newsreader 24pt/14pt + Newsreader 14pt CJK (zero YaHei fallback) + Noto Sans SC + Cascadia Mono
        public static readonly MediaFontFamily DisplayFont = new MediaFontFamily("Newsreader 24pt, Newsreader 14pt CJK, Georgia, Noto Sans SC");
        public static readonly MediaFontFamily SerifFont = new MediaFontFamily("Newsreader 14pt, Newsreader 14pt CJK, Georgia, Noto Sans SC");
        public static readonly MediaFontFamily MonoFont = new MediaFontFamily("Cascadia Mono, Consolas, Noto Sans SC");
        public static readonly MediaFontFamily SansFont = new MediaFontFamily("Noto Sans SC, Segoe UI Variable Text, Microsoft YaHei UI");

        static Palette()
        {
            ApplyTheme(true);
        }

        public static bool ReadWindowsAppsUseLight()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", false))
                {
                    if (key != null)
                    {
                        object v = key.GetValue("AppsUseLightTheme");
                        if (v is int) return ((int)v) != 0;
                    }
                }
            }
            catch { }
            return true;
        }

        public static bool ReadWindowsTaskbarUseLight()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", false))
                {
                    if (key != null)
                    {
                        object v = key.GetValue("SystemUsesLightTheme");
                        if (v is int) return ((int)v) != 0;
                    }
                }
            }
            catch { }
            return ReadWindowsAppsUseLight();
        }

        public static void ApplyTheme(bool isLight)
        {
            IsLight = isLight;
            if (isLight)
            {
                Surface        = MediaColor.FromRgb(0xF7, 0xF8, 0xF9); // Opaque cool porcelain bone fallback
                SurfaceGlass   = MediaColor.FromArgb(0xC2, 0xF6, 0xF8, 0xFA); // ~76% Regular frosted glass tint
                RowActive      = MediaColor.FromRgb(0xEC, 0xED, 0xF0);
                RowActiveGlass = MediaColor.FromArgb(0x6E, 0xE2, 0xE5, 0xEB); // ~43% subtle frosted inset
                RowHover       = MediaColor.FromRgb(0xF0, 0xF1, 0xF3);
                RowHoverGlass  = MediaColor.FromArgb(0x58, 0xE8, 0xEB, 0xF0);
                RowActiveHover = MediaColor.FromRgb(0xE4, 0xE6, 0xEA);
                RowErrorHover  = MediaColor.FromRgb(0xF5, 0xEC, 0xEB);
                Hairline       = MediaColor.FromArgb(0x90, 0xC8, 0xCD, 0xD5);
                GlassRimTop    = MediaColor.FromArgb(0xDE, 0xFF, 0xFF, 0xFF); // Specular light catch
                GlassRimMid    = MediaColor.FromArgb(0x68, 0xCC, 0xD1, 0xDA);
                GlassRimBottom = MediaColor.FromArgb(0x88, 0xB8, 0xC0, 0xCC);
                SheenColor     = MediaColor.FromArgb(0x58, 0xFF, 0xFF, 0xFF); // Soft optical hover sheen
                RippleColor    = MediaColor.FromArgb(0x2E, 0x3A, 0x49, 0x58); // Feathered liquid-wave crest
                Ink            = MediaColor.FromRgb(0x13, 0x15, 0x18); // 17.20:1 on Surface
                InkSecondary   = MediaColor.FromRgb(0x38, 0x3D, 0x45); // 10.28:1 on Surface
                Muted          = MediaColor.FromRgb(0x53, 0x5A, 0x64); // 5.95:1 on RowActive
                Subtle         = MediaColor.FromRgb(0x60, 0x67, 0x71); // 5.37:1 on Surface
                Accent         = MediaColor.FromRgb(0x3A, 0x49, 0x58); // Cold anodized slate-pewter (8.69:1)
                AccentHover    = MediaColor.FromRgb(0x28, 0x34, 0x40);
                Amber          = MediaColor.FromRgb(0x8E, 0x52, 0x0A); // 5.88:1 on Surface
                Crimson        = MediaColor.FromRgb(0xA8, 0x32, 0x2E); // 6.25:1 on Surface
                ShadowColor    = MediaColor.FromRgb(0x0A, 0x0D, 0x12);
                ShadowOpacity  = 0.14;
            }
            else
            {
                Surface        = MediaColor.FromRgb(0x16, 0x18, 0x1B); // Opaque cold obsidian fallback
                SurfaceGlass   = MediaColor.FromArgb(0xBE, 0x16, 0x18, 0x1C); // ~75% Regular frosted glass tint
                RowActive      = MediaColor.FromRgb(0x21, 0x24, 0x29);
                RowActiveGlass = MediaColor.FromArgb(0x6A, 0x2D, 0x32, 0x3A); // ~42% subtle frosted inset
                RowHover       = MediaColor.FromRgb(0x1E, 0x20, 0x25);
                RowHoverGlass  = MediaColor.FromArgb(0x4C, 0x33, 0x39, 0x43);
                RowActiveHover = MediaColor.FromRgb(0x28, 0x2C, 0x33);
                RowErrorHover  = MediaColor.FromRgb(0x28, 0x1E, 0x1F);
                Hairline       = MediaColor.FromArgb(0x80, 0x3A, 0x40, 0x4A);
                GlassRimTop    = MediaColor.FromArgb(0x48, 0xFF, 0xFF, 0xFF); // Crisp Apple dark top bevel
                GlassRimMid    = MediaColor.FromArgb(0x1E, 0x9C, 0xA6, 0xB8);
                GlassRimBottom = MediaColor.FromArgb(0x32, 0x00, 0x00, 0x00);
                SheenColor     = MediaColor.FromArgb(0x26, 0xE8, 0xEE, 0xF7); // Whisper cool glass pointer sheen
                RippleColor    = MediaColor.FromArgb(0x36, 0xE2, 0xEC, 0xF7); // Feathered frost-glass wave crest
                Ink            = MediaColor.FromRgb(0xEC, 0xEE, 0xF1); // 15.30:1 softened bone white
                InkSecondary   = MediaColor.FromRgb(0xC8, 0xCC, 0xD3); // 11.04:1 on Surface
                Muted          = MediaColor.FromRgb(0x9A, 0xA2, 0xAD); // 6.04:1 on RowActive
                Subtle         = MediaColor.FromRgb(0x85, 0x8D, 0x98); // 5.30:1 on Surface
                Accent         = MediaColor.FromRgb(0xB2, 0xC2, 0xD2); // Cool frost-pewter (9.78:1)
                AccentHover    = MediaColor.FromRgb(0xCC, 0xD8, 0xE4);
                Amber          = MediaColor.FromRgb(0xDC, 0xA3, 0x4B); // 7.95:1 on Surface
                Crimson        = MediaColor.FromRgb(0xE5, 0x7A, 0x74); // 6.24:1 on Surface
                ShadowColor    = MediaColor.FromRgb(0x00, 0x00, 0x00);
                ShadowOpacity  = 0.52;
            }
        }

        public static System.Windows.Media.LinearGradientBrush BuildGlassRimBrush()
        {
            var g = new System.Windows.Media.LinearGradientBrush
            {
                StartPoint = new MediaPoint(0.0, 0.0),
                EndPoint = new MediaPoint(1.0, 1.0)
            };
            g.GradientStops.Add(new GradientStop(GlassRimTop, 0.0));
            g.GradientStops.Add(new GradientStop(GlassRimMid, 0.42));
            g.GradientStops.Add(new GradientStop(GlassRimBottom, 1.0));
            g.Freeze();
            return g;
        }

        public static System.Windows.Media.RadialGradientBrush BuildRippleWaveBrush(MediaColor peakColor)
        {
            var g = new System.Windows.Media.RadialGradientBrush
            {
                RadiusX = 0.5,
                RadiusY = 0.5,
                Center = new MediaPoint(0.5, 0.5),
                GradientOrigin = new MediaPoint(0.5, 0.5)
            };
            byte a = peakColor.A;
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb((byte)(a * 0.18), peakColor.R, peakColor.G, peakColor.B), 0.0));
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb((byte)(a * 0.14), peakColor.R, peakColor.G, peakColor.B), 0.58));
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb(a, peakColor.R, peakColor.G, peakColor.B), 0.80));
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb((byte)(a * 0.35), peakColor.R, peakColor.G, peakColor.B), 0.91));
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb(0x00, peakColor.R, peakColor.G, peakColor.B), 1.0));
            g.Freeze();
            return g;
        }

        public static System.Windows.Media.LinearGradientBrush BuildTopHighlightBrush()
        {
            var g = new System.Windows.Media.LinearGradientBrush
            {
                StartPoint = new MediaPoint(0.0, 0.0),
                EndPoint = new MediaPoint(1.0, 0.0)
            };
            byte peak = IsLight ? (byte)0xB0 : (byte)0x30;
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb(0x00, 0xFF, 0xFF, 0xFF), 0.0));
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb(peak, 0xFF, 0xFF, 0xFF), 0.35));
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb(peak, 0xFF, 0xFF, 0xFF), 0.65));
            g.GradientStops.Add(new GradientStop(MediaColor.FromArgb(0x00, 0xFF, 0xFF, 0xFF), 1.0));
            g.Freeze();
            return g;
        }

        public static MediaSolidBrush Brush(MediaColor c)
        {
            var b = new MediaSolidBrush(c);
            b.Freeze();
            return b;
        }
    }

    public class TrayPopupWindow : Window
    {
        private readonly Grid _shellWrap;
        private readonly Border _shell;
        private readonly WpfRect _shellStroke;
        private readonly WpfRect _topSpecular;
        private readonly DropShadowEffect _shellShadow;
        private readonly TranslateTransform _slide;
        private readonly ScaleTransform _scale;
        private readonly bool _useNativeWin11Backdrop;
        private bool _glassActive;
        private readonly TextBlock _brandText;
        private readonly TextBlock _headerMeta;
        private readonly TextBlock _totalTextBlock;
        private readonly Run _totalIntRun;
        private readonly Run _totalFracRun;
        private readonly Run _totalUnitRun;
        private readonly WpfRect _topDivider;
        private readonly WpfRect _shimmerBar;
        private readonly TranslateTransform _shimmerShift;
        private readonly StackPanel _rowsPanel;
        private readonly WpfRect _bottomDivider;
        private readonly TextBlock _footerStatus;
        private readonly TextBlock _updateLink = new TextBlock { Visibility=Visibility.Collapsed, VerticalAlignment=VerticalAlignment.Center, FontSize=11, Cursor=Cursors.Hand };
        private Action _onUpdate;
        public void ShowUpdate(string tag, Action click)
        {
            _onUpdate=click;
            _updateLink.Text="↑ 更新 "+tag;
            _updateLink.Foreground=Palette.Brush(Palette.Accent);
            _footerStatus.Visibility=tag.Length==0 ? Visibility.Visible : Visibility.Collapsed;
            _updateLink.Visibility=tag.Length==0 ? Visibility.Collapsed : Visibility.Visible;
        }
        private readonly Button _refreshBtn;
        private readonly Button _cliBtn;
        private readonly RotateTransform _refreshSpin;
        private readonly TextBlock _refreshLabel;

        private readonly Action _onRefresh;
        private readonly Action _onOpenCli;
        private readonly Action _onOpenSettings;
        private readonly Action _onManage;
        private readonly Action<ProfileRow> _onRename;
        private readonly Action<ProfileRow> _onSelectProfile;
        private readonly Action _onToggleAutostart;
        private readonly Func<bool> _isAutostartEnabled;
        private readonly Action _onExit;
        private readonly Action _onHidden;
        private readonly DispatcherTimer _flashTimer;
        private readonly DispatcherTimer _hideTimer;

        private readonly List<Border> _rowBorders = new List<Border>();
        private readonly List<ProfileRow> _rowProfiles = new List<ProfileRow>();
        private int _focusIndex = -1;
        private string _baseFooterText = "等待更新";
        private double _displayedTotal = 0;
        private bool _hasDisplayedTotal = false;
        private bool _isClosingAnim = false;
        private bool _isRefreshing = false;
        private bool _useTwoDecimals = false;
        public int LastHideTick { get; private set; }

        // Two faces and the exposed folds of buddy-ribbon-v1, in the original 256-unit grid.
        private static Viewbox BuildRibbonMark()
        {
            var canvas = new Canvas { Width = 256, Height = 256 };
            var top = new System.Windows.Media.LinearGradientBrush(
                MediaColor.FromRgb(0x33, 0xCD, 0xEB), MediaColor.FromRgb(0x00, 0x68, 0xFA),
                new MediaPoint(0.25, 0.08), new MediaPoint(0.58, 0.82));
            var bottom = new System.Windows.Media.LinearGradientBrush(
                MediaColor.FromRgb(0x1C, 0x3D, 0xEF), MediaColor.FromRgb(0x70, 0x5C, 0xFD),
                new MediaPoint(0.42, 0.27), new MediaPoint(0.65, 1.0));
            canvas.Children.Add(new System.Windows.Shapes.Path {
                Fill = Palette.Brush(MediaColor.FromRgb(0x0A, 0x41, 0xC0)),
                Data = Geometry.Parse("M12,122 L79,136 53,162 33,155 Q10,148 12,122 Z")
            });
            canvas.Children.Add(new System.Windows.Shapes.Path {
                Fill = Palette.Brush(MediaColor.FromRgb(0x59, 0x4D, 0xDE)),
                Data = Geometry.Parse("M244,134 L177,120 203,94 223,101 Q246,108 244,134 Z")
            });
            canvas.Children.Add(new System.Windows.Shapes.Path {
                Fill = top,
                Data = Geometry.Parse("M12,125 Q12,110 24,98 L98,24 Q111,11 133,17 L216,42 Q240,50 224,72 L192,104 138,87 Q131,85 125,91 L80,136 C57,157 12,151 12,125 Z")
            });
            canvas.Children.Add(new System.Windows.Shapes.Path {
                Fill = bottom,
                Data = Geometry.Parse("M244,131 Q244,146 232,158 L158,232 Q145,245 123,239 L40,214 Q16,206 32,184 L64,152 118,169 Q125,171 131,165 L176,120 C199,99 244,105 244,131 Z")
            });
            return new Viewbox { Child = canvas, Stretch = Stretch.Uniform, IsHitTestVisible = false };
        }

        public TrayPopupWindow(
            string iconPath,
            Action onRefresh,
            Action onOpenCli,
            Action<ProfileRow> onSelectProfile,
            Action<ProfileRow> onRename,
            Action onHidden)
            : this(onOpenCli, onRefresh, onOpenCli, null, onSelectProfile, onRename, null, null, null, onHidden)
        {
        }

        public TrayPopupWindow(
            Action onManage,
            Action onRefresh,
            Action onOpenCli,
            Action onOpenSettings,
            Action<ProfileRow> onSelectProfile,
            Action<ProfileRow> onRename,
            Action onToggleAutostart,
            Func<bool> isAutostartEnabled,
            Action onExit,
            Action onHidden)
        {
            _onRefresh = onRefresh;
            _onOpenCli = onOpenCli;
            _onOpenSettings = onOpenSettings;
            _onManage = onManage;
            _onSelectProfile = onSelectProfile;
            _onRename = onRename;
            _onToggleAutostart = onToggleAutostart;
            _isAutostartEnabled = isAutostartEnabled;
            _onExit = onExit;
            _onHidden = onHidden;
            LastHideTick = Environment.TickCount - 10000;

            _useNativeWin11Backdrop = GlassNative.IsWin11OrLater();
            _glassActive = _useNativeWin11Backdrop && GlassNative.CanUseGlass();

            Title = "CB Switch";
            Width = _useNativeWin11Backdrop ? 276 : 308; // Native DWM supplies shadow on Win11
            SizeToContent = SizeToContent.Height;
            WindowStyle = WindowStyle.None;
            if (_useNativeWin11Backdrop)
            {
                // Real Win11 Acrylic transient popover: non-layered window + extended glass frame
                AllowsTransparency = false;
                Background = System.Windows.Media.Brushes.Transparent;
                WindowChrome.SetWindowChrome(this, new WindowChrome
                {
                    GlassFrameThickness = new Thickness(-1),
                    CaptionHeight = 0,
                    CornerRadius = new CornerRadius(0),
                    ResizeBorderThickness = new Thickness(0),
                    UseAeroCaptionButtons = false
                });
            }
            else
            {
                AllowsTransparency = true;
                Background = System.Windows.Media.Brushes.Transparent;
            }
            ShowInTaskbar = false;
            Topmost = true;
            ResizeMode = ResizeMode.NoResize;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
            TextOptions.SetTextRenderingMode(this, TextRenderingMode.ClearType);

            _slide = new TranslateTransform(0, 8);
            _scale = new ScaleTransform(0.98, 0.98);
            var tg = new TransformGroup();
            tg.Children.Add(_scale);
            tg.Children.Add(_slide);

            var outer = new Grid { Margin = _useNativeWin11Backdrop ? new Thickness(0) : new Thickness(16) };

            double strokeDip = ExactStrokeDip(GetSystemDpiScale());

            _shellShadow = _useNativeWin11Backdrop ? null : new DropShadowEffect
            {
                Color = Palette.ShadowColor,
                BlurRadius = 22,
                ShadowDepth = 6,
                Direction = 270,
                Opacity = Palette.ShadowOpacity,
                RenderingBias = RenderingBias.Performance
            };

            // Separate fill and stroke to keep 1 physical pixel border even at 125%/150%/200% DPI.
            _shellWrap = new Grid
            {
                RenderTransform = tg,
                RenderTransformOrigin = new MediaPoint(0.5, 1.0),
                Opacity = 0,
                Effect = _shellShadow,
                UseLayoutRounding = true,
                SnapsToDevicePixels = true
            };

            double shellRadius = _useNativeWin11Backdrop ? 8 : 14; // Matches Win11 DWM rounded corner tightly

            // Outer radius 14 DIP (or 8 DIP matching DWM on Win11); rows inset 6 DIP -> concentric row radius 8 DIP.
            _shell = new Border
            {
                Background = Palette.Brush(_glassActive ? Palette.SurfaceGlass : Palette.Surface),
                BorderThickness = new Thickness(0),
                CornerRadius = new CornerRadius(shellRadius),
                Padding = new Thickness(16, 14, 16, 12),
                UseLayoutRounding = true,
                SnapsToDevicePixels = true
            };

            _shellStroke = new WpfRect
            {
                RadiusX = shellRadius,
                RadiusY = shellRadius,
                Stroke = _glassActive ? (System.Windows.Media.Brush)Palette.BuildGlassRimBrush() : Palette.Brush(Palette.Hairline),
                StrokeThickness = strokeDip,
                Fill = System.Windows.Media.Brushes.Transparent,
                IsHitTestVisible = false,
                SnapsToDevicePixels = true
            };

            // Delicate top specular refraction line inside the glass shell.
            _topSpecular = new WpfRect
            {
                Height = strokeDip,
                Margin = new Thickness(shellRadius + 4, strokeDip, shellRadius + 4, 0),
                VerticalAlignment = VerticalAlignment.Top,
                Fill = Palette.BuildTopHighlightBrush(),
                Opacity = _glassActive ? 1.0 : 0.0,
                IsHitTestVisible = false,
                SnapsToDevicePixels = true
            };

            SourceInitialized += (s, e) =>
            {
                if (_useNativeWin11Backdrop)
                {
                    UpdateBackdrop();
                    ApplyGlassBrushes();
                }
            };

            var rootStack = new StackPanel();

            // Header (Apple restraint): compact brand mark + title | quiet signed summary
            var header = new DockPanel { Margin = new Thickness(0, 0, 0, 12), LastChildFill = false };

            var brandWrap = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                VerticalAlignment = VerticalAlignment.Center,
                Cursor = Cursors.Hand,
                ToolTip = "点击刷新余额 (F5)"
            };
            brandWrap.MouseLeftButtonUp += (s, e) => { if (!_isRefreshing && _onRefresh != null) _onRefresh(); };

            var iconBox = new Border
            {
                Width = 20,
                Height = 20,
                Opacity = 1.0,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 7.5, 0)
            };
            iconBox.Child = BuildRibbonMark();
            _brandText = new TextBlock
            {
                Text = "CB Switch",
                FontFamily = Palette.SerifFont,
                FontSize = 12,
                FontWeight = FontWeights.Medium,
                Foreground = Palette.Brush(Palette.Ink),
                VerticalAlignment = VerticalAlignment.Center
            };
            brandWrap.Children.Add(iconBox);
            brandWrap.Children.Add(_brandText);
            DockPanel.SetDock(brandWrap, Dock.Left);
            header.Children.Add(brandWrap);

            _headerMeta = new TextBlock
            {
                Text = "",
                FontFamily = Palette.SansFont,
                FontSize = 10.5,
                Foreground = Palette.Brush(Palette.Subtle),
                VerticalAlignment = VerticalAlignment.Center
            };
            DockPanel.SetDock(_headerMeta, Dock.Right);
            header.Children.Add(_headerMeta);
            rootStack.Children.Add(header);

            // Hero total: restrained Claude editorial scale (25 DIP Medium integer, unified gentle 25 DIP decimals)
            // Single TextBlock with Runs guarantees exact typographic baseline alignment.
            var hero = new Grid { Margin = new Thickness(0, 0, 0, 12) };
            _totalIntRun = new Run("—")
            {
                FontFamily = Palette.DisplayFont,
                FontSize = 25,
                FontWeight = FontWeights.Medium,
                Foreground = Palette.Brush(Palette.Ink)
            };
            _totalFracRun = new Run("")
            {
                FontFamily = Palette.DisplayFont,
                FontSize = 25,
                FontWeight = FontWeights.Normal,
                Foreground = Palette.Brush(Palette.InkSecondary)
            };
            _totalUnitRun = new Run("  积分")
            {
                FontFamily = Palette.SansFont,
                FontSize = 10.5,
                FontWeight = FontWeights.Normal,
                Foreground = Palette.Brush(Palette.Subtle)
            };
            _totalTextBlock = new TextBlock
            {
                VerticalAlignment = VerticalAlignment.Bottom,
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            _totalTextBlock.Inlines.Add(_totalIntRun);
            _totalTextBlock.Inlines.Add(_totalFracRun);
            _totalTextBlock.Inlines.Add(_totalUnitRun);
            Typography.SetNumeralAlignment(_totalTextBlock, FontNumeralAlignment.Tabular);
            hero.Children.Add(_totalTextBlock);
            rootStack.Children.Add(hero);

            // Divider 1: hairline + optional indeterminate sweep during refresh only
            var dividerGrid = new Grid { Height = 2, Margin = new Thickness(0, 0, 0, 8), ClipToBounds = true };
            _topDivider = new WpfRect { Height = strokeDip, VerticalAlignment = VerticalAlignment.Center, Fill = Palette.Brush(Palette.Hairline) };
            dividerGrid.Children.Add(_topDivider);

            _shimmerShift = new TranslateTransform(-120, 0);
            _shimmerBar = new WpfRect
            {
                Width = 96,
                Height = 1.5,
                HorizontalAlignment = HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Center,
                Fill = Palette.Brush(Palette.Accent),
                Opacity = 0,
                RenderTransform = _shimmerShift
            };
            dividerGrid.Children.Add(_shimmerBar);
            rootStack.Children.Add(dividerGrid);

            // Flat account rows (no nested cards, no pills, no bars)
            _rowsPanel = new StackPanel { Margin = new Thickness(0, 0, 0, 8) };
            rootStack.Children.Add(_rowsPanel);

            // Divider 2
            _bottomDivider = new WpfRect { Height = strokeDip, Fill = Palette.Brush(Palette.Hairline), Margin = new Thickness(0, 0, 0, 8) };
            rootStack.Children.Add(_bottomDivider);

            // Quiet compact footer: timestamp / transient status on left, Refresh & Terminal on right
            var footer = new DockPanel { LastChildFill = true };
            var acts = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            _refreshSpin = new RotateTransform(0);
            var refreshIcon = new TextBlock
            {
                Text = "↻",
                FontFamily = Palette.SansFont,
                FontSize = 11.5,
                RenderTransform = _refreshSpin,
                RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                Margin = new Thickness(0, -1, 3.5, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            _refreshLabel = new TextBlock
            {
                Text = "刷新",
                FontFamily = Palette.SansFont,
                FontSize = 11,
                VerticalAlignment = VerticalAlignment.Center
            };
            var refreshContent = new StackPanel { Orientation = Orientation.Horizontal };
            refreshContent.Children.Add(refreshIcon);
            refreshContent.Children.Add(_refreshLabel);
            _refreshBtn = MakeFooterButton(refreshContent);
            _refreshBtn.Click += (s, e) => { if (!_isRefreshing && _onRefresh != null) _onRefresh(); };

            _cliBtn = MakeFooterButton(new TextBlock
            {
                Text = "终端",
                FontFamily = Palette.SansFont,
                FontSize = 11,
                VerticalAlignment = VerticalAlignment.Center
            });
            _cliBtn.Margin = new Thickness(2, 0, -6, 0);
            _cliBtn.Click += (s, e) => { HideAnimated(); if (_onOpenCli != null) _onOpenCli(); };

            acts.Children.Add(_refreshBtn);
            acts.Children.Add(_cliBtn);
            DockPanel.SetDock(acts, Dock.Right);
            footer.Children.Add(acts);

            _footerStatus = new TextBlock
            {
                Text = _baseFooterText,
                FontFamily = Palette.SansFont,
                FontSize = 10.5,
                Foreground = Palette.Brush(Palette.Subtle),
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis,
                Margin = new Thickness(0, 0, 8, 0)
            };
            _updateLink.MouseLeftButtonUp += (s,e) => { if (_onUpdate!=null) _onUpdate(); };
            DockPanel.SetDock(_updateLink,Dock.Left);
            footer.Children.Add(_updateLink);
            footer.Children.Add(_footerStatus);
            rootStack.Children.Add(footer);

            _shell.Child = rootStack;
            _shellWrap.Children.Add(_shell);
            _shellWrap.Children.Add(_topSpecular);
            _shellWrap.Children.Add(_shellStroke);
            outer.Children.Add(_shellWrap);
            Content = outer;

            _flashTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2.8) };
            _flashTimer.Tick += (s, e) =>
            {
                _flashTimer.Stop();
                _footerStatus.Foreground = Palette.Brush(Palette.Subtle);
                _footerStatus.Text = _baseFooterText;
            };

            _hideTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(140) };
            _hideTimer.Tick += (s, e) =>
            {
                _hideTimer.Stop();
                _isClosingAnim = false;
                Hide();
                _rowsPanel.Children.Clear();
                if (_onHidden != null) _onHidden();
            };

            Deactivated += (s, e) =>
            {
                if (IsVisible && !_isClosingAnim)
                {
                    LastHideTick = Environment.TickCount;
                    HideAnimated();
                }
            };
            KeyDown += (s, e) =>
            {
                if (e.Key == Key.Escape)
                {
                    LastHideTick = Environment.TickCount;
                    HideAnimated();
                }
                else if ((e.Key == Key.F5 || (e.Key == Key.R && (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control)) &&
                         !_isRefreshing && _onRefresh != null)
                {
                    e.Handled = true;
                    _onRefresh();
                }
                else if (e.Key == Key.Down && _rowBorders.Count > 0)
                {
                    e.Handled = true;
                    SetKeyboardFocus(_focusIndex < 0 ? 0 : (_focusIndex + 1) % _rowBorders.Count);
                }
                else if (e.Key == Key.Up && _rowBorders.Count > 0)
                {
                    e.Handled = true;
                    SetKeyboardFocus(_focusIndex < 0 ? _rowBorders.Count - 1 : (_focusIndex - 1 + _rowBorders.Count) % _rowBorders.Count);
                }
                else if (e.Key == Key.Enter && _focusIndex >= 0 && _focusIndex < _rowProfiles.Count && _onSelectProfile != null)
                {
                    e.Handled = true;
                    _onSelectProfile(_rowProfiles[_focusIndex]);
                }
            };
        }

        private void SetKeyboardFocus(int index)
        {
            _focusIndex = index;
            double strokeDip = ExactStrokeDip(GetCurrentDpiScale());
            for (int i = 0; i < _rowBorders.Count; i++)
            {
                bool focused = (i == _focusIndex);
                _rowBorders[i].BorderBrush = focused ? Palette.Brush(Palette.Accent) : System.Windows.Media.Brushes.Transparent;
                _rowBorders[i].BorderThickness = focused ? new Thickness(strokeDip) : new Thickness(0);
            }
        }

        private ControlTemplate BuildFooterButtonTemplate()
        {
            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border), "bd");
            bd.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(6));
            bd.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            bd.AppendChild(cp);
            tpl.VisualTree = bd;

            var hoverTrigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hoverTrigger.Setters.Add(new Setter(Border.BackgroundProperty, Palette.Brush(_glassActive ? Palette.RowHoverGlass : Palette.RowHover), "bd"));
            hoverTrigger.Setters.Add(new Setter(Control.ForegroundProperty, Palette.Brush(Palette.Ink)));
            tpl.Triggers.Add(hoverTrigger);
            return tpl;
        }

        private Button MakeFooterButton(object content)
        {
            return new Button
            {
                Content = content,
                Background = System.Windows.Media.Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = Palette.Brush(Palette.Muted),
                Padding = new Thickness(6, 3, 6, 3),
                Cursor = Cursors.Hand,
                Focusable = false,
                Template = BuildFooterButtonTemplate()
            };
        }

        private ContextMenu BuildRowContextMenu(ProfileRow r)
        {
            var menuTpl = new ControlTemplate(typeof(ContextMenu));
            var menuBd = new FrameworkElementFactory(typeof(Border));
            menuBd.SetValue(Border.BackgroundProperty, Palette.Brush(Palette.Surface));
            menuBd.SetValue(Border.BorderBrushProperty, Palette.Brush(Palette.Hairline));
            menuBd.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            menuBd.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
            menuBd.SetValue(Border.PaddingProperty, new Thickness(4));
            var menuStack = new FrameworkElementFactory(typeof(StackPanel));
            menuStack.SetValue(Panel.IsItemsHostProperty, true);
            menuBd.AppendChild(menuStack);
            menuTpl.VisualTree = menuBd;

            var menu = new ContextMenu
            {
                Template = menuTpl,
                FontFamily = Palette.SansFont,
                FontSize = 11.5,
                HasDropShadow = true
            };

            if (!r.active)
            {
                menu.Items.Add(MakeMenuItem("切换到 " + r.name, false, () => { if (_onSelectProfile != null) _onSelectProfile(r); }));
            }
            menu.Items.Add(MakeMenuItem("在终端改名", false, () => { HideAnimated(); if (_onRename != null) _onRename(r); }));
            menu.Items.Add(MakeMenuSeparator());
            menu.Items.Add(MakeMenuItem("刷新余额", false, () => { if (!_isRefreshing && _onRefresh != null) _onRefresh(); }));
            menu.Items.Add(MakeMenuItem("账号管理", false, () => { HideAnimated(); if (_onManage != null) _onManage(); }));
            if (_onOpenSettings != null)
            {
                menu.Items.Add(MakeMenuItem("终端设置", false, () => { HideAnimated(); _onOpenSettings(); }));
            }
            if (_onToggleAutostart != null && _isAutostartEnabled != null)
            {
                menu.Items.Add(MakeMenuItem("开机自启", _isAutostartEnabled(), () => _onToggleAutostart()));
            }
            if (_onExit != null)
            {
                menu.Items.Add(MakeMenuSeparator());
                menu.Items.Add(MakeMenuItem("退出", false, _onExit));
            }
            return menu;
        }

        private static Separator MakeMenuSeparator()
        {
            var sepTpl = new ControlTemplate(typeof(Separator));
            var line = new FrameworkElementFactory(typeof(WpfRect));
            line.SetValue(FrameworkElement.HeightProperty, 1.0);
            line.SetValue(FrameworkElement.MarginProperty, new Thickness(6, 4, 6, 4));
            line.SetValue(Shape.FillProperty, Palette.Brush(Palette.Hairline));
            sepTpl.VisualTree = line;
            return new Separator { Template = sepTpl };
        }

        private static MenuItem MakeMenuItem(string header, bool isChecked, Action action)
        {
            var tpl = new ControlTemplate(typeof(MenuItem));
            var bd = new FrameworkElementFactory(typeof(Border), "bd");
            bd.SetValue(Border.BackgroundProperty, System.Windows.Media.Brushes.Transparent);
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(5));
            bd.SetValue(Border.PaddingProperty, new Thickness(8, 5, 16, 5));
            var grid = new FrameworkElementFactory(typeof(Grid));
            var checkCol = new FrameworkElementFactory(typeof(ColumnDefinition));
            checkCol.SetValue(ColumnDefinition.WidthProperty, new GridLength(16));
            var textCol = new FrameworkElementFactory(typeof(ColumnDefinition));
            textCol.SetValue(ColumnDefinition.WidthProperty, new GridLength(1, GridUnitType.Star));
            grid.AppendChild(checkCol);
            grid.AppendChild(textCol);

            var check = new FrameworkElementFactory(typeof(TextBlock));
            check.SetValue(TextBlock.TextProperty, isChecked ? "✓" : "");
            check.SetValue(TextBlock.ForegroundProperty, Palette.Brush(Palette.Accent));
            check.SetValue(TextBlock.FontSizeProperty, 11.0);
            check.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            check.SetValue(Grid.ColumnProperty, 0);
            grid.AppendChild(check);

            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.ContentSourceProperty, "Header");
            cp.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
            cp.SetValue(Grid.ColumnProperty, 1);
            grid.AppendChild(cp);

            bd.AppendChild(grid);
            tpl.VisualTree = bd;

            var hover = new Trigger { Property = MenuItem.IsHighlightedProperty, Value = true };
            hover.Setters.Add(new Setter(Border.BackgroundProperty, Palette.Brush(Palette.RowHover), "bd"));
            tpl.Triggers.Add(hover);

            var item = new MenuItem
            {
                Header = header,
                Foreground = Palette.Brush(Palette.Ink),
                FontFamily = Palette.SansFont,
                FontSize = 11.5,
                Cursor = Cursors.Hand,
                Template = tpl
            };
            item.Click += (s, e) => action();
            return item;
        }

        private double GetCurrentDpiScale()
        {
            var src = PresentationSource.FromVisual(this);
            if (src != null && src.CompositionTarget != null && src.CompositionTarget.TransformToDevice.M11 > 0)
            {
                return src.CompositionTarget.TransformToDevice.M11;
            }
            return GetSystemDpiScale();
        }

        private static double GetSystemDpiScale()
        {
            try
            {
                using (var g = Graphics.FromHwnd(IntPtr.Zero))
                {
                    if (g.DpiX > 0) return g.DpiX / 96.0;
                }
            }
            catch { }
            return 1.0;
        }

        private static double ExactStrokeDip(double dpiScale)
        {
            if (dpiScale <= 0) return 1.0;
            double px = Math.Max(1.0, Math.Round(1.0 * dpiScale));
            return px / dpiScale;
        }

        private void ApplyGlassBrushes()
        {
            double strokeDip = ExactStrokeDip(GetCurrentDpiScale());
            _shell.Background = Palette.Brush(_glassActive ? Palette.SurfaceGlass : Palette.Surface);
            _shellStroke.Stroke = _glassActive ? (System.Windows.Media.Brush)Palette.BuildGlassRimBrush() : Palette.Brush(Palette.Hairline);
            _shellStroke.StrokeThickness = strokeDip;
            _topSpecular.Fill = Palette.BuildTopHighlightBrush();
            _topSpecular.Opacity = _glassActive ? 1.0 : 0.0;
            _topSpecular.Height = strokeDip;
        }

        private void UpdateBackdrop()
        {
            bool enabled = _useNativeWin11Backdrop && GlassNative.CanUseGlass();
            _glassActive = _useNativeWin11Backdrop && GlassNative.ApplyWin11Acrylic(this, Palette.IsLight, enabled) && enabled;
        }

        public void ApplyCurrentTheme(StatusPayload currentData)
        {
            double strokeDip = ExactStrokeDip(GetCurrentDpiScale());
            UpdateBackdrop();
            ApplyGlassBrushes();
            if (_shellShadow != null)
            {
                _shellShadow.Color = Palette.ShadowColor;
                _shellShadow.Opacity = Palette.ShadowOpacity;
            }
            _brandText.Foreground = Palette.Brush(Palette.Ink);
            _headerMeta.Foreground = Palette.Brush(Palette.Subtle);
            _totalIntRun.Foreground = Palette.Brush(Palette.Ink);
            _totalFracRun.Foreground = Palette.Brush(Palette.InkSecondary);
            _totalUnitRun.Foreground = Palette.Brush(Palette.Subtle);
            _topDivider.Fill = Palette.Brush(Palette.Hairline);
            _topDivider.Height = strokeDip;
            _shimmerBar.Fill = Palette.Brush(Palette.Accent);
            _bottomDivider.Fill = Palette.Brush(Palette.Hairline);
            _bottomDivider.Height = strokeDip;
            _footerStatus.Foreground = Palette.Brush(Palette.Subtle);
            _refreshBtn.Foreground = Palette.Brush(Palette.Muted);
            _refreshBtn.Template = BuildFooterButtonTemplate();
            _cliBtn.Foreground = Palette.Brush(Palette.Muted);
            _cliBtn.Template = BuildFooterButtonTemplate();
            if (currentData != null) RenderData(currentData, false, false);
        }

        public void SetRefreshing(bool active)
        {
            _isRefreshing = active;
            _refreshBtn.IsEnabled = !active;
            _refreshLabel.Text = active ? "刷新中" : "刷新";

            if (active)
            {
                var spin = new DoubleAnimation(0, 360, TimeSpan.FromMilliseconds(720))
                {
                    RepeatBehavior = RepeatBehavior.Forever
                };
                _refreshSpin.BeginAnimation(RotateTransform.AngleProperty, spin);

                _shimmerBar.BeginAnimation(OpacityProperty, new DoubleAnimation(0.9, TimeSpan.FromMilliseconds(160)));
                var slide = new DoubleAnimation(-100, 260, TimeSpan.FromMilliseconds(880))
                {
                    RepeatBehavior = RepeatBehavior.Forever,
                    EasingFunction = new CubicEase { EasingMode = EasingMode.EaseInOut }
                };
                _shimmerShift.BeginAnimation(TranslateTransform.XProperty, slide);
            }
            else
            {
                _refreshSpin.BeginAnimation(RotateTransform.AngleProperty, null);
                _refreshSpin.Angle = 0;
                _shimmerShift.BeginAnimation(TranslateTransform.XProperty, null);
                _shimmerBar.BeginAnimation(OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(200)));
            }
        }

        public void FlashFooter(string text, bool isAlert)
        {
            _flashTimer.Stop();
            _footerStatus.Foreground = Palette.Brush(isAlert ? Palette.Crimson : Palette.Accent);
            _footerStatus.Text = text;
            _flashTimer.Start();
        }

        public void RenderData(StatusPayload data, bool animateNumbers, bool staggerRows)
        {
            if (data == null || !data.ok)
            {
                _headerMeta.Text = "";
                SetTotalDisplay(null, false);
                _totalUnitRun.Text = "";
                _rowsPanel.Children.Clear();
                _rowsPanel.Children.Add(new TextBlock
                {
                    Text = data != null && !string.IsNullOrEmpty(data.error) ? data.error : "读取状态失败",
                    FontFamily = Palette.SansFont,
                    FontSize = 11.5,
                    Foreground = Palette.Brush(Palette.Crimson),
                    Margin = new Thickness(0, 6, 0, 6)
                });
                return;
            }

            if (data.updatedAt > 0)
            {
                var dt = DateTimeOffset.FromUnixTimeMilliseconds(data.updatedAt).ToLocalTime().DateTime;
                _baseFooterText = dt.ToString(dt.Date == DateTime.Today ? "HH:mm" : "MM-dd HH:mm") + (data.fromCache ? " 缓存" : " 更新");
            }
            else
            {
                _baseFooterText = data.signinMode == "off" ? "手动刷新积分" : "尚未刷新";
            }
            if (!_flashTimer.IsEnabled)
            {
                _footerStatus.Foreground = Palette.Brush(Palette.Subtle);
                _footerStatus.Text = _baseFooterText;
            }

            var list = data.profiles ?? new ProfileRow[0];
            _useTwoDecimals = false;
            if (data.total.HasValue && Math.Abs(data.total.Value - Math.Round(data.total.Value)) >= 0.005)
            {
                _useTwoDecimals = true;
            }
            else
            {
                for (int i = 0; i < list.Length; i++)
                {
                    if (list[i].balanceOk && list[i].balance.HasValue &&
                        Math.Abs(list[i].balance.Value - Math.Round(list[i].balance.Value)) >= 0.005)
                    {
                        _useTwoDecimals = true;
                        break;
                    }
                }
            }

            if (data.signinMode != "off" && data.linked > 0)
            {
                _headerMeta.Text = "已签 " + data.signed + "/" + data.linked;
            }
            else if (list.Length > 0)
            {
                _headerMeta.Text = list.Length + " 个账号";
            }
            else
            {
                _headerMeta.Text = "";
            }

            bool isPartial = data.total.HasValue && list.Length > 0 && data.counted > 0 && data.counted < list.Length;
            _totalUnitRun.Text = data.total.HasValue
                ? (isPartial ? "  积分 · " + data.counted + "/" + list.Length : "  积分")
                : "";

            if (data.total.HasValue)
            {
                double target = data.total.Value;
                if (animateNumbers && _hasDisplayedTotal && Math.Abs(target - _displayedTotal) > 0.001)
                {
                    AnimateNumber(_displayedTotal, target);
                }
                else
                {
                    SetTotalDisplay(target, _useTwoDecimals);
                }
                _displayedTotal = target;
                _hasDisplayedTotal = true;
            }
            else
            {
                SetTotalDisplay(null, false);
                _hasDisplayedTotal = false;
            }

            _rowsPanel.Children.Clear();
            _rowBorders.Clear();
            _rowProfiles.Clear();
            _focusIndex = -1;
            for (int i = 0; i < list.Length; i++)
            {
                var rowEl = BuildAccountRow(list[i], i < list.Length - 1, staggerRows ? i : -1);
                _rowsPanel.Children.Add(rowEl);
                _rowBorders.Add((Border)rowEl);
                _rowProfiles.Add(list[i]);
            }
        }

        private void SetTotalDisplay(double? val, bool showDecimals)
        {
            if (!val.HasValue)
            {
                _totalIntRun.Text = "—";
                _totalIntRun.Foreground = Palette.Brush(Palette.Subtle);
                _totalFracRun.Text = "";
                return;
            }
            _totalIntRun.Foreground = Palette.Brush(Palette.Ink);
            string formatted = val.Value.ToString(showDecimals ? "0.00" : "0", CultureInfo.InvariantCulture);
            int dotIdx = formatted.IndexOf('.');
            if (dotIdx >= 0)
            {
                _totalIntRun.Text = formatted.Substring(0, dotIdx);
                _totalFracRun.Text = formatted.Substring(dotIdx);
            }
            else
            {
                _totalIntRun.Text = formatted;
                _totalFracRun.Text = "";
            }
        }

        private void AnimateNumber(double from, double to)
        {
            var sw = Stopwatch.StartNew();
            const double durMs = 360.0;
            var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(16) };
            timer.Tick += (s, e) =>
            {
                double p = Math.Min(1.0, sw.Elapsed.TotalMilliseconds / durMs);
                double ease = 1.0 - Math.Pow(1.0 - p, 3);
                SetTotalDisplay(from + (to - from) * ease, _useTwoDecimals);
                if (p >= 1.0) timer.Stop();
            };
            timer.Start();
        }

        private string FormatRowCredit(double val)
        {
            if (_useTwoDecimals) return val.ToString("0.00", CultureInfo.InvariantCulture);
            if (Math.Abs(val - Math.Round(val)) < 0.005) return ((long)Math.Round(val)).ToString(CultureInfo.InvariantCulture);
            return val.ToString("0.00", CultureInfo.InvariantCulture);
        }

        private void SpawnRipple(Canvas host, MediaPoint origin, double width, double height, MediaColor color)
        {
            if (host == null || !GlassNative.AnimationsEnabled()) return;
            double dx = Math.Max(origin.X, width - origin.X);
            double dy = Math.Max(origin.Y, height - origin.Y);
            double maxRadius = Math.Sqrt(dx * dx + dy * dy) + 12.0;
            double diameter = Math.Max(40.0, maxRadius * 2.0);

            var scale = new ScaleTransform(0.12, 0.12);
            var ripple = new Ellipse
            {
                Width = diameter,
                Height = diameter,
                Fill = Palette.BuildRippleWaveBrush(color),
                Opacity = 1.0,
                RenderTransform = scale,
                RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                IsHitTestVisible = false
            };
            Canvas.SetLeft(ripple, origin.X - diameter / 2.0);
            Canvas.SetTop(ripple, origin.Y - diameter / 2.0);
            host.Children.Add(ripple);

            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            var scaleAnim = new DoubleAnimation(0.12, 1.0, TimeSpan.FromMilliseconds(460)) { EasingFunction = ease };
            var fadeAnim = new DoubleAnimation(1.0, 0.0, TimeSpan.FromMilliseconds(500)) { EasingFunction = ease };
            fadeAnim.Completed += (s, e) => host.Children.Remove(ripple);

            scale.BeginAnimation(ScaleTransform.ScaleXProperty, scaleAnim);
            scale.BeginAnimation(ScaleTransform.ScaleYProperty, scaleAnim);
            ripple.BeginAnimation(OpacityProperty, fadeAnim);
        }

        private UIElement BuildAccountRow(ProfileRow r, bool addGap, int staggerIndex)
        {
            bool isBad = r.severity == "error";
            bool isLow = !isBad && r.low;
            bool isWarn = !isBad && r.severity == "warning";

            MediaColor activeFill = _glassActive ? Palette.RowActiveGlass : Palette.RowActive;
            MediaColor hoverFill = isBad
                ? Palette.RowErrorHover
                : (r.active ? Palette.RowActiveHover : (_glassActive ? Palette.RowHoverGlass : Palette.RowHover));
            MediaColor baseBg = r.active ? activeFill : Colors.Transparent;
            var bgBrush = new MediaSolidBrush(baseBg);

            var rowScale = new ScaleTransform(1.0, 1.0);
            var rowLift = new TranslateTransform(0, staggerIndex >= 0 ? 5 : 0);
            var rowTg = new TransformGroup();
            rowTg.Children.Add(rowScale);
            rowTg.Children.Add(rowLift);

            // Flat borderless row with concentric 8 DIP radius (outer 14 - inset 6 = 8).
            var row = new Border
            {
                Background = bgBrush,
                BorderBrush = System.Windows.Media.Brushes.Transparent,
                BorderThickness = new Thickness(0),
                CornerRadius = new CornerRadius(8),
                Margin = new Thickness(-10, 0, -10, addGap ? 2 : 0),
                Padding = new Thickness(0),
                Cursor = Cursors.Hand,
                UseLayoutRounding = true,
                SnapsToDevicePixels = true,
                RenderTransform = rowTg,
                RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                Opacity = staggerIndex >= 0 ? 0 : 1
            };

            string detail = r.name + " · " + BuildSubText(r, isBad, isLow, false);
            if (r.sampledAt > 0) detail += "\n余额记录  " + DateTimeOffset.FromUnixTimeMilliseconds(r.sampledAt).ToLocalTime().ToString("MM-dd HH:mm:ss");
            if (r.blockedReason == "uid_mismatch" || r.blockedReason == "duplicate_uid") detail += "\n终端 → 账号管理 → 登录修复";
            row.ToolTip = detail + "\n单击切换 · 右键更多";

            var rowClip = new RectangleGeometry(new Rect(0, 0, 0, 0), 8, 8);
            var fxLayer = new Grid { Clip = rowClip };

            // Cursor-following optical glass sheen (clipped strictly to concentric row bounds)
            var sheenBrush = new RadialGradientBrush
            {
                RadiusX = 0.55,
                RadiusY = 1.25,
                Center = new MediaPoint(0.5, 0.5),
                GradientOrigin = new MediaPoint(0.5, 0.5)
            };
            MediaColor spotTint = isBad ? MediaColor.FromArgb(0x28, Palette.Crimson.R, Palette.Crimson.G, Palette.Crimson.B) : Palette.SheenColor;
            sheenBrush.GradientStops.Add(new GradientStop(spotTint, 0.0));
            sheenBrush.GradientStops.Add(new GradientStop(MediaColor.FromArgb(0, spotTint.R, spotTint.G, spotTint.B), 1.0));
            var sheen = new WpfRect { Name = "RowSheen", Fill = sheenBrush, Opacity = 0, IsHitTestVisible = false };
            fxLayer.Children.Add(sheen);

            // Click ripple layer (self-cleaning Ellipses spawned at exact click point)
            var rippleHost = new Canvas { Name = "RowRippleHost", IsHitTestVisible = false };
            fxLayer.Children.Add(rippleHost);

            var grid = new Grid { Margin = new Thickness(10, 6.5, 10, 6.5) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(11) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            // Keep the indicator rail quiet for healthy inactive accounts.
            ScaleTransform dotScale = null;
            if (isBad || isWarn || r.active)
            {
                MediaColor dotColor = isBad ? Palette.Crimson : (isWarn ? Palette.Amber : Palette.Accent);
                dotScale = new ScaleTransform(1.0, 1.0);
                var dot = new Ellipse
                {
                    Width = 5,
                    Height = 5,
                    Fill = Palette.Brush(dotColor),
                    HorizontalAlignment = HorizontalAlignment.Left,
                    VerticalAlignment = VerticalAlignment.Center,
                    RenderTransform = dotScale,
                    RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                    Margin = new Thickness(0, 1, 0, 0)
                };
                Grid.SetRow(dot, 0);
                Grid.SetColumn(dot, 0);
                grid.Children.Add(dot);
            }

            // Line 1: account name (native Newsreader Medium when active) + right-aligned tabular balance
            var nameTb = new TextBlock
            {
                Text = r.name,
                FontFamily = Palette.SerifFont,
                FontSize = 14,
                FontWeight = r.active ? FontWeights.Medium : FontWeights.Normal,
                Foreground = Palette.Brush(r.active ? Palette.Ink : Palette.InkSecondary),
                VerticalAlignment = VerticalAlignment.Center,
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            Grid.SetRow(nameTb, 0);
            Grid.SetColumn(nameTb, 1);
            grid.Children.Add(nameTb);

            var rightTb = new TextBlock
            {
                HorizontalAlignment = HorizontalAlignment.Right,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(12, 0.5, 0, 0)
            };
            if (isBad && !r.balanceOk)
            {
                bool isNumericCode = r.balanceStatus == "auth_rejected";
                rightTb.Text = isNumericCode ? "401"
                    : r.blockedReason == "duplicate_uid" ? "撞号"
                    : r.blockedReason == "expired" || r.balanceStatus == "expired" ? "过期"
                    : r.blockedReason == "logged_out" ? "已登出"
                    : !r.loggedIn ? "未登录"
                    : "异常";
                rightTb.FontFamily = isNumericCode ? Palette.MonoFont : Palette.SansFont;
                rightTb.FontSize = isNumericCode ? 13 : 11.5;
                rightTb.FontWeight = FontWeights.Normal;
                rightTb.Foreground = Palette.Brush(Palette.Crimson);
            }
            else if (r.balanceOk && r.balance.HasValue)
            {
                rightTb.Text = FormatRowCredit(r.balance.Value);
                rightTb.FontFamily = Palette.MonoFont;
                rightTb.FontSize = 13.5;
                rightTb.FontWeight = FontWeights.Normal;
                rightTb.Foreground = Palette.Brush(isLow ? Palette.Amber : (r.active ? Palette.Ink : Palette.InkSecondary));
                Typography.SetNumeralAlignment(rightTb, FontNumeralAlignment.Tabular);
            }
            else
            {
                rightTb.Text = r.balanceStatus == "network" ? "离线" : "—";
                rightTb.FontFamily = Palette.SansFont;
                rightTb.FontSize = 12;
                rightTb.Foreground = Palette.Brush(Palette.Subtle);
            }
            Grid.SetRow(rightTb, 0);
            Grid.SetColumn(rightTb, 2);
            grid.Children.Add(rightTb);

            // Line 2: compact quiet status spanning columns 1..2 so long warnings never wrap tightly
            var subTb = new TextBlock
            {
                Text = BuildSubText(r, isBad, isLow, true),
                FontFamily = Palette.SansFont,
                FontSize = 10.5,
                Foreground = Palette.Brush(isBad ? Palette.Crimson : (isLow ? Palette.Amber : (r.active ? Palette.Muted : Palette.Subtle))),
                TextTrimming = TextTrimming.CharacterEllipsis,
                Margin = new Thickness(0, 1.5, 0, 0)
            };
            Grid.SetRow(subTb, 1);
            Grid.SetColumn(subTb, 1);
            Grid.SetColumnSpan(subTb, 2);
            grid.Children.Add(subTb);

            fxLayer.Children.Add(grid);
            fxLayer.SizeChanged += (s, e) =>
            {
                rowClip.Rect = new Rect(0, 0, Math.Max(0, e.NewSize.Width), Math.Max(0, e.NewSize.Height));
            };
            row.Child = fxLayer;

            row.MouseEnter += (s, e) =>
            {
                if (_focusIndex >= 0) SetKeyboardFocus(-1);
                bgBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(hoverFill, TimeSpan.FromMilliseconds(120)));
                if (GlassNative.AnimationsEnabled())
                {
                    sheen.BeginAnimation(OpacityProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(150)));
                    if (dotScale != null)
                    {
                        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                        dotScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.24, TimeSpan.FromMilliseconds(140)) { EasingFunction = ease });
                        dotScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.24, TimeSpan.FromMilliseconds(140)) { EasingFunction = ease });
                    }
                }
            };
            row.MouseMove += (s, e) =>
            {
                if (fxLayer.ActualWidth > 0 && fxLayer.ActualHeight > 0)
                {
                    var pt = e.GetPosition(fxLayer);
                    var norm = new MediaPoint(pt.X / fxLayer.ActualWidth, pt.Y / fxLayer.ActualHeight);
                    sheenBrush.Center = norm;
                    sheenBrush.GradientOrigin = norm;
                }
            };
            row.MouseLeave += (s, e) =>
            {
                bgBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(baseBg, TimeSpan.FromMilliseconds(160)));
                sheen.BeginAnimation(OpacityProperty, new DoubleAnimation(0.0, TimeSpan.FromMilliseconds(190)));
                rowScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(120)));
                rowScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(120)));
                if (dotScale != null)
                {
                    dotScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(160)));
                    dotScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(160)));
                }
            };
            row.MouseLeftButtonDown += (s, e) =>
            {
                var pt = e.GetPosition(fxLayer);
                SpawnRipple(rippleHost, pt, fxLayer.ActualWidth, fxLayer.ActualHeight, isBad ? MediaColor.FromArgb(0x28, Palette.Crimson.R, Palette.Crimson.G, Palette.Crimson.B) : Palette.RippleColor);
                if (GlassNative.AnimationsEnabled())
                {
                    rowScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.982, TimeSpan.FromMilliseconds(65)));
                    rowScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.982, TimeSpan.FromMilliseconds(65)));
                }
            };
            row.MouseLeftButtonUp += (s, e) =>
            {
                if (GlassNative.AnimationsEnabled())
                {
                    var spring = new BackEase { EasingMode = EasingMode.EaseOut, Amplitude = 0.28 };
                    rowScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(210)) { EasingFunction = spring });
                    rowScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(210)) { EasingFunction = spring });
                }
                if (_onSelectProfile != null) _onSelectProfile(r);
            };
            row.MouseRightButtonUp += (s, e) =>
            {
                e.Handled = true;
                var menu = BuildRowContextMenu(r);
                menu.PlacementTarget = row;
                menu.Placement = PlacementMode.MousePoint;
                menu.IsOpen = true;
            };

            if (staggerIndex >= 0 && GlassNative.AnimationsEnabled())
            {
                var delay = TimeSpan.FromMilliseconds(25 + staggerIndex * 35);
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                row.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(180)) { BeginTime = delay, EasingFunction = ease });
                rowLift.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(5, 0, TimeSpan.FromMilliseconds(190)) { BeginTime = delay, EasingFunction = ease });
            }
            else if (staggerIndex >= 0)
            {
                row.Opacity = 1;
                rowLift.Y = 0;
            }

            return row;
        }

        private static string BuildSubText(ProfileRow r, bool isBad, bool isLow, bool includeActiveTag)
        {
            string status;
            if (r.blockedReason == "name_collision") status = "签到账号同名冲突";
            else if (r.blockedReason == "invalid_auth") status = "凭据损坏 · 需重登";
            else if (r.balanceStatus == "mismatch") status = "快照身份不符";
            else if (r.blockedReason == "duplicate_uid") status = "与 " + string.Join(",", r.conflictWith ?? new string[0]) + " 撞号";
            else if (r.blockedReason == "uid_mismatch") status = "身份与绑定不符";
            else if (r.blockedReason == "logged_out") status = "已登出 · 需重登";
            else if (r.blockedReason == "expired" || r.balanceStatus == "expired") status = "凭据已过期 · 重登";
            else if (!r.loggedIn) status = "未登录 · 终端登录";
            else if (r.balanceStatus == "auth_rejected") status = "余额认证被拒 · 请检查";
            else if (r.balanceStatus == "pending") status = "凭据已更新 · 待刷新";
            else if (r.signinPending) status = (r.todaySigned ? "已签" : "未签") + " · 等待复检";
            else if (r.signinError) status = (r.todaySigned ? "已签 · " : "未签 · ") + (r.signinResult == "AUTH_REJECTED" ? "签到认证被拒" : "检查异常");
            else if (r.stale && r.sampledAt > 0) status = "缓存 · " + DateTimeOffset.FromUnixTimeMilliseconds(r.sampledAt).ToLocalTime().ToString("MM-dd HH:mm");
            else if (r.balanceStatus == "network") status = "网络波动 · 未判掉线";
            else if (r.balanceStatus == "forbidden") status = "余额查询无权限";
            else if (r.balanceStatus == "missing") status = "快照不存在";
            else if (isLow) status = "积分偏低" + (r.streakDays.HasValue ? " · " + r.streakDays.Value + "天" : "");
            else if (!r.signinEnabled) status = "签到未启用";
            else
            {
                status = r.todaySigned ? "已签" : "待签";
                if (r.streakDays.HasValue) status += " " + r.streakDays.Value + "天";
            }

            if (includeActiveTag && r.active && !isBad)
            {
                return "当前 · " + status;
            }
            return status;
        }

        public void ShowNearTray(StatusPayload currentData)
        {
            _hideTimer.Stop();
            _isClosingAnim = false;

            if (currentData != null)
            {
                RenderData(currentData, false, true);
            }

            if (!IsVisible)
            {
                _shellWrap.Opacity = 0;
                _slide.Y = 8;
                _scale.ScaleX = 0.98;
                _scale.ScaleY = 0.98;
                Show();
            }
            double strokeDip = ExactStrokeDip(GetCurrentDpiScale());
            _shellStroke.StrokeThickness = strokeDip;
            _topDivider.Height = strokeDip;
            _bottomDivider.Height = strokeDip;
            UpdateLayout();
            PositionAboveTaskbar();
            Activate();

            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            _shellWrap.BeginAnimation(OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
            _slide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(190)) { EasingFunction = ease });
            _scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(190)) { EasingFunction = ease });
            _scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(190)) { EasingFunction = ease });
        }

        public void HideAnimated()
        {
            if (!IsVisible || _isClosingAnim) return;
            _isClosingAnim = true;
            var ease = new CubicEase { EasingMode = EasingMode.EaseIn };
            _shellWrap.BeginAnimation(OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(120)) { EasingFunction = ease });
            _slide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(6, TimeSpan.FromMilliseconds(120)) { EasingFunction = ease });
            _hideTimer.Start();
        }

        private void PositionAboveTaskbar()
        {
            var mouse = Forms.Control.MousePosition;
            var screen = Forms.Screen.FromPoint(mouse);
            var wa = screen.WorkingArea;

            double dpiX = 1.0, dpiY = 1.0;
            var src = PresentationSource.FromVisual(this);
            if (src != null && src.CompositionTarget != null)
            {
                dpiX = src.CompositionTarget.TransformToDevice.M11;
                dpiY = src.CompositionTarget.TransformToDevice.M22;
            }

            double waLeft = wa.Left / dpiX;
            double waRight = wa.Right / dpiX;
            double waTop = wa.Top / dpiY;
            double waBottom = wa.Bottom / dpiY;
            double mx = mouse.X / dpiX;

            double pad = _useNativeWin11Backdrop ? -10.0 : 8.0; // Native Win11 window gets 10 DIP breathing margin from taskbar/edge
            double targetLeft = mx - ActualWidth / 2.0;
            if (targetLeft + ActualWidth > waRight + pad) targetLeft = waRight - ActualWidth + pad;
            if (targetLeft < waLeft - pad) targetLeft = waLeft - pad;

            double targetTop = waBottom - ActualHeight + pad;
            if (targetTop < waTop) targetTop = waTop;

            Left = Math.Round(targetLeft);
            Top = Math.Round(targetTop);
        }
    }

    public class TrayApp : System.Windows.Application
    {
        private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunRegName = "CBSwitchTray";
        private const string ApprovalRegPath = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

        private readonly string _binDir;
        private readonly string _rootDir;
        private readonly string _buddyScript;
        private readonly string _cbpickCmd;
        private readonly string _iconPath;
        private readonly string _autoSigninDir;
        private readonly string _nodeExe;
        private readonly Bitmap _baseIconBitmap;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        private readonly List<Forms.ToolStripItem> _dynamicMenuItems = new List<Forms.ToolStripItem>();
        private Forms.NotifyIcon _notify;
        private Forms.ContextMenuStrip _menu;
        private Forms.ToolStripMenuItem _autostartItem;
        private TrayPopupWindow _popup;
        private Icon _currentTrayIcon;
        private StatusPayload _lastPayload;
        private FileSystemWatcher _rootWatcher;
        private FileSystemWatcher _binWatcher;
        private FileSystemWatcher _settingsWatcher;
        private FileSystemWatcher _signinWatcher;
        private DispatcherTimer _debounceTimer;
        private long _generation;
        private bool _refreshInFlight = false;
        private bool _switchInFlight = false;
        private ProfileRow _pendingSwitchTarget = null;
        private bool _exitRequested = false;

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetProcessWorkingSetSize(IntPtr hProcess, IntPtr dwMinimumWorkingSetSize, IntPtr dwMaximumWorkingSetSize);

        private static void TrimMemory()
        {
            try
            {
                GC.Collect(2, GCCollectionMode.Optimized, false);
                SetProcessWorkingSetSize(Process.GetCurrentProcess().Handle, (IntPtr)(-1), (IntPtr)(-1));
            }
            catch { }
        }

        public TrayApp()
        {
            _binDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            _rootDir = IOPath.GetDirectoryName(_binDir);
            _buddyScript = IOPath.Combine(_binDir, "buddy.cjs");
            _cbpickCmd = IOPath.Combine(_binDir, "cbpick.cmd");
            _iconPath = IOPath.Combine(_binDir, "icons", "buddy-ribbon-v1-256.png");

            TrayConfig cfg = LoadConfig(IOPath.Combine(_binDir, "config.json"));
            string envSignin = Environment.GetEnvironmentVariable("CB_AUTO_SIGNIN_DIR");
            _autoSigninDir = !string.IsNullOrEmpty(envSignin) ? envSignin
                : (cfg != null && !string.IsNullOrEmpty(cfg.autoSigninDir)) ? cfg.autoSigninDir
                : IOPath.Combine(IOPath.GetDirectoryName(_rootDir) ?? _rootDir, "workbuddy-auto-signin");

            string envNode = Environment.GetEnvironmentVariable("CB_NODE_EXE");
            _nodeExe = !string.IsNullOrEmpty(envNode) ? envNode
                : (cfg != null && !string.IsNullOrEmpty(cfg.nodeExe)) ? cfg.nodeExe
                : FindNodeOnPath();

            if (File.Exists(_iconPath))
            {
                try
                {
                    byte[] bytes = File.ReadAllBytes(_iconPath);
                    using (var ms = new MemoryStream(bytes))
                    using (var loaded = System.Drawing.Image.FromStream(ms))
                    {
                        var small = new Bitmap(64, 64, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
                        using (var g = Graphics.FromImage(small))
                        {
                            g.SmoothingMode = SmoothingMode.AntiAlias;
                            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                            g.CompositingQuality = CompositingQuality.HighQuality;
                            g.Clear(System.Drawing.Color.Transparent);
                            g.DrawImage(loaded, new System.Drawing.Rectangle(0, 0, 64, 64));
                        }
                        _baseIconBitmap = small;
                    }
                }
                catch { }
            }
            ShutdownMode = ShutdownMode.OnExplicitShutdown;
        }

        private TrayConfig LoadConfig(string path)
        {
            try
            {
                if (File.Exists(path))
                {
                    return _json.Deserialize<TrayConfig>(File.ReadAllText(path, Encoding.UTF8));
                }
            }
            catch { }
            return null;
        }

        private static string FindNodeOnPath()
        {
            try
            {
                string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
                foreach (string dir in pathEnv.Split(';'))
                {
                    string trimmed = dir.Trim().Trim('"');
                    if (string.IsNullOrEmpty(trimmed)) continue;
                    string cand = IOPath.Combine(trimmed, "node.exe");
                    if (File.Exists(cand)) return cand;
                }
            }
            catch { }
            return "node";
        }

        private bool OwnsStartupEntry(RegistryKey key)
        {
            return key != null && String.Equals((key.GetValue(RunRegName) as string ?? "").Trim('"'),
                IOPath.Combine(_binDir, "cb_tray.exe"), StringComparison.OrdinalIgnoreCase);
        }

        private static bool DisabledByWindows(byte[] approval)
        {
            return approval != null && approval.Length >= 4 &&
                (BitConverter.ToUInt32(approval, 0) == 3 || BitConverter.ToUInt32(approval, 0) == 7);
        }

        private bool IsAutostartEnabled()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunRegPath, false))
                using (var approval = Registry.CurrentUser.OpenSubKey(ApprovalRegPath, false))
                {
                    return OwnsStartupEntry(key) && (approval == null ||
                        !DisabledByWindows(approval.GetValue(RunRegName) as byte[]));
                }
            }
            catch { return false; }
        }

        private void ToggleAutostart()
        {
            try
            {
                using (var key = Registry.CurrentUser.CreateSubKey(RunRegPath))
                {
                    if (key == null) return;
                    if (key.GetValue(RunRegName) != null && !OwnsStartupEntry(key))
                    {
                        _notify.ShowBalloonTip(3000, "CB Switch", "已保留其他安装的自启项", Forms.ToolTipIcon.Warning);
                        return;
                    }
                    if (IsAutostartEnabled())
                    {
                        key.DeleteValue(RunRegName, false);
                        if (_popup != null && _popup.IsVisible) _popup.FlashFooter("已关闭开机自启", false);
                    }
                    else
                    {
                        string exePath = Process.GetCurrentProcess().MainModule.FileName;
                        key.SetValue(RunRegName, "\"" + exePath + "\"");
                        // Only an explicit enable action may clear a disabled startup flag.
                        using (var approval = Registry.CurrentUser.OpenSubKey(ApprovalRegPath, true))
                        {
                            if (approval != null && DisabledByWindows(approval.GetValue(RunRegName) as byte[]))
                                approval.DeleteValue(RunRegName, false);
                        }
                        if (!IsAutostartEnabled()) throw new InvalidOperationException("请在 Windows 启动应用中启用 CB Switch");
                        if (_popup != null && _popup.IsVisible) _popup.FlashFooter("已开启开机自启", false);
                    }
                }
            }
            catch (Exception ex)
            {
                if (_popup != null && _popup.IsVisible) _popup.FlashFooter("设置自启失败：" + ex.Message, true);
            }
        }

        private TrayPopupWindow EnsurePopup()
        {
            if (_popup == null)
            {
                _popup = new TrayPopupWindow(
                    () => OpenCli("manage"),
                    TriggerRefreshAsync,
                    OpenCli,
                    () => OpenCli("settings"),
                    RequestSwitchProfile,
                    RenameInTerminal,
                    ToggleAutostart,
                    IsAutostartEnabled,
                    ExitApp,
                    TrimMemory);
                _popup.SetRefreshing(_refreshInFlight);
            }
            return _popup;
        }

        private void RebuildAccountMenuItems()
        {
            foreach (var old in _dynamicMenuItems)
            {
                _menu.Items.Remove(old);
                old.Dispose();
            }
            _dynamicMenuItems.Clear();

            if (_lastPayload == null || !_lastPayload.ok || _lastPayload.profiles == null || _lastPayload.profiles.Length == 0)
                return;

            int idx = 0;
            foreach (var p in _lastPayload.profiles)
            {
                ProfileRow target = p;
                string labelVal = FormatBalanceShort(p);
                var item = new Forms.ToolStripMenuItem(p.name + "    " + labelVal)
                {
                    Checked = p.active
                };
                item.Click += (s, ev) => RequestSwitchProfile(target);
                _menu.Items.Insert(idx++, item);
                _dynamicMenuItems.Add(item);
            }
            var sep = new Forms.ToolStripSeparator();
            _menu.Items.Insert(idx, sep);
            _dynamicMenuItems.Add(sep);
        }

        private static string FormatBalanceShort(ProfileRow p)
        {
            if (p.blockedReason == "duplicate_uid") return "撞号";
            if (p.blockedReason == "uid_mismatch") return "身份不符";
            if (p.balanceOk && p.balance.HasValue)
            {
                return Math.Abs(p.balance.Value - Math.Round(p.balance.Value)) < 0.005
                    ? ((long)Math.Round(p.balance.Value)).ToString(CultureInfo.InvariantCulture)
                    : p.balance.Value.ToString("0.00", CultureInfo.InvariantCulture);
            }
            if (p.balanceStatus == "auth_rejected") return "401";
            if (p.blockedReason == "expired" || p.balanceStatus == "expired") return "过期";
            if (p.blockedReason == "logged_out") return "已登出";
            if (!p.loggedIn) return "未登录";
            if (p.balanceStatus == "network") return "离线";
            return "—";
        }

        private string _available = "";
        private bool _updating, _installing;
        private DateTime _updateStamp;
        private DateTime UpdateStamp()
        {
            return File.GetLastWriteTimeUtc(IOPath.Combine(_rootDir, "update-state.json"));
        }
        private DispatcherTimer _updateTimer;

        private async void CheckUpdate(bool install)
        {
            if (_updating || _exitRequested) return;
            _updating = true;
            _installing = install;
            try
            {
                var psi = new ProcessStartInfo {
                    FileName = _nodeExe, WorkingDirectory = _binDir,
                    Arguments = "\""+IOPath.Combine(_binDir,"update.cjs")+"\" " +
                        (install ? "install "+_available+" "+Process.GetCurrentProcess().Id : "check"),
                    UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
                };
                using (var p = Process.Start(psi))
                {
                    string line = await p.StandardOutput.ReadLineAsync();
                    while (install && line != null && line.StartsWith("PROGRESS "))
                    {
                        if (!_exitRequested && _popup != null) _popup.FlashFooter("下载 " + line.Substring(9) + "%", false);
                        line = await p.StandardOutput.ReadLineAsync();
                    }
                    if (_exitRequested) return;
                    if (install)
                    {
                        if (line == "READY") { ExitApp(); return; }
                        _notify.ShowBalloonTip(6000,"CB Switch","下载或校验失败，未安装。请检查网络或手动下载。",Forms.ToolTipIcon.Warning);
                    }
                    else if (line != null)
                    {
                        _updateStamp = UpdateStamp();
                        _available = "";
                        if (System.Text.RegularExpressions.Regex.IsMatch(line, @"^v\d+\.\d+\.\d+$")) _available = line;
                        else if (line.Length > 0) _notify.ShowBalloonTip(5000,"CB Switch",line,Forms.ToolTipIcon.Info);
                    }
                }
            }
            catch (Exception ex)
            {
                Trace.WriteLine(ex.Message);
                if (install && !_exitRequested) _notify.ShowBalloonTip(5000,"CB Switch","无法启动更新，请检查 Node.js。",Forms.ToolTipIcon.Warning);
            }
            finally
            {
                _installing = _updating = false;
                if (!_exitRequested && _popup != null) DisplayUpdate(_popup);
            }
        }

        private void DisplayUpdate(TrayPopupWindow popup)
        {
            if (_installing) return;
            popup.ShowUpdate(_available, () => {
                if (_updating || _switchInFlight || _refreshInFlight) { popup.FlashFooter("请稍后重试", false); return; }
                if (!File.Exists(IOPath.Combine(_rootDir,"unins000.exe")))
                {
                    Process.Start(new ProcessStartInfo("https://github.com/flackoye/cb-switch/releases/latest"){UseShellExecute=true});
                    return;
                }
                popup.ShowUpdate("", null);
                popup.FlashFooter("下载并校验中…", false);
                CheckUpdate(true);
            });
        }

        protected override void OnStartup(StartupEventArgs e)
        {
            base.OnStartup(e);
            Palette.ApplyTheme(Palette.ReadWindowsAppsUseLight());
            SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;

            _menu = new Forms.ContextMenuStrip();
            _menu.Items.Add("刷新余额", null, (s, ev) => TriggerRefreshAsync());
            _menu.Items.Add("账号管理", null, (s, ev) => OpenCli("manage"));
            _menu.Items.Add("终端设置", null, (s, ev) => OpenCli("settings"));
            _autostartItem = new Forms.ToolStripMenuItem("开机自启") { CheckOnClick = false };
            _autostartItem.Click += (s, ev) => ToggleAutostart();
            _menu.Items.Add(_autostartItem);
            _menu.Items.Add(new Forms.ToolStripSeparator());
            _menu.Items.Add("退出", null, (s, ev) => ExitApp());
            _menu.Opening += (s, ev) =>
            {
                RebuildAccountMenuItems();
                _autostartItem.Checked = IsAutostartEnabled();
            };

            _currentTrayIcon = BuildStatusIcon(null);
            _notify = new Forms.NotifyIcon
            {
                Icon = _currentTrayIcon,
                Text = "CB Switch",
                ContextMenuStrip = _menu,
                Visible = true
            };
            _notify.MouseClick += (s, ev) =>
            {
                if (ev.Button != Forms.MouseButtons.Left) return;
                if (_popup != null && _popup.IsVisible)
                {
                    _popup.HideAnimated();
                    return;
                }
                if (_popup != null)
                {
                    int elapsed = unchecked(Environment.TickCount - _popup.LastHideTick);
                    if (elapsed >= 0 && elapsed < 220) return;
                }

                var popup = EnsurePopup();
                DisplayUpdate(popup);
                popup.ShowNearTray(_lastPayload);
                if (_updateStamp != UpdateStamp()) CheckUpdate(false);
                if (_lastPayload == null || !_lastPayload.ok || (_lastPayload.signinMode == "auto" &&
                    (_lastPayload.updatedAt <= 0 || DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - _lastPayload.updatedAt > 60000L * Math.Max(1, _lastPayload.refreshMinutes))))
                {
                    TriggerRefreshAsync();
                }
            };

            _debounceTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(450) };
            _debounceTimer.Tick += (s, ev) =>
            {
                _debounceTimer.Stop();
                UpdateSigninWatcher();
                if (!_switchInFlight && _pendingSwitchTarget == null)
                {
                    ReloadCachedAsync(false);
                }
            };
            SetupWatchers();
            ReloadCachedAsync(false);
            _updateTimer = new DispatcherTimer { Interval=TimeSpan.FromDays(1) };
            _updateTimer.Tick += (s,ev) => CheckUpdate(false);
            _updateTimer.Start();
            CheckUpdate(false);
        }

        private static bool UseLight(StatusPayload data)
        {
            if (data != null && data.theme == "light") return true;
            if (data != null && data.theme == "dark") return false;
            return Palette.ReadWindowsAppsUseLight();
        }

        private void OnUserPreferenceChanged(object sender, UserPreferenceChangedEventArgs e)
        {
            if (e.Category != UserPreferenceCategory.General &&
                e.Category != UserPreferenceCategory.Color &&
                e.Category != UserPreferenceCategory.VisualStyle) return;
            Dispatcher.BeginInvoke(new Action(() =>
            {
                if (_exitRequested) return;
                bool light = UseLight(_lastPayload);
                Palette.ApplyTheme(light);
                if (_popup != null) _popup.ApplyCurrentTheme(_popup.IsVisible ? _lastPayload : null);
                UpdateTrayVisual(_lastPayload);
            }));
        }

        private void SetupWatchers()
        {
            _settingsWatcher = MakeWatcher(_binDir, "config.json");
            _rootWatcher = MakeWatcher(_rootDir, "profiles.json");
            _binWatcher = MakeWatcher(_binDir, "balance-cache.json");
            UpdateSigninWatcher();
        }

        private void UpdateSigninWatcher()
        {
            TrayConfig cfg = LoadConfig(IOPath.Combine(_binDir, "config.json"));
            bool enabled = cfg != null && (cfg.signinMode == "auto" || cfg.signinMode == "read");
            if (!enabled && _signinWatcher != null)
            {
                _signinWatcher.Dispose();
                _signinWatcher = null;
            }
            if (enabled && _signinWatcher == null && Directory.Exists(_autoSigninDir))
                _signinWatcher = MakeWatcher(_autoSigninDir, "signin.log");
        }

        private FileSystemWatcher MakeWatcher(string dir, string filter)
        {
            try
            {
                var w = new FileSystemWatcher(dir, filter)
                {
                    NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size,
                    EnableRaisingEvents = true
                };
                FileSystemEventHandler handler = (s, e) =>
                {
                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        _debounceTimer.Stop();
                        _debounceTimer.Start();
                    }));
                };
                w.Changed += handler;
                w.Created += handler;
                w.Renamed += (s, e) => handler(s, e);
                return w;
            }
            catch
            {
                return null;
            }
        }

        private string RunBuddy(string args, int timeoutMs)
        {
            var psi = new ProcessStartInfo
            {
                FileName = _nodeExe,
                Arguments = "\"" + _buddyScript + "\" " + args,
                WorkingDirectory = _binDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            using (var proc = Process.Start(psi))
            {
                var stdout = proc.StandardOutput.ReadToEndAsync();
                var stderr = proc.StandardError.ReadToEndAsync();
                var clock = Stopwatch.StartNew();
                if (!proc.WaitForExit(timeoutMs))
                {
                    try { proc.Kill(); } catch { }
                    throw new TimeoutException("查询超时");
                }
                int left = Math.Max(0, timeoutMs - (int)clock.ElapsedMilliseconds);
                if (!Task.WaitAll(new Task[] { stdout, stderr }, left))
                    throw new TimeoutException("等待子进程输出超时");
                string raw = stdout.Result.Trim();
                if (raw.Length == 0) throw new InvalidOperationException("命令无输出，退出码 " + proc.ExitCode);
                return raw;
            }
        }

        private void ReloadCachedAsync(bool animate)
        {
            long generation = ++_generation;
            Task.Run(() =>
            {
                try
                {
                    string raw = RunBuddy("status-json --cached", 8000);
                    return _json.Deserialize<StatusPayload>(raw);
                }
                catch (Exception ex)
                {
                    return new StatusPayload { ok = false, error = ex.Message };
                }
            }).ContinueWith(t =>
            {
                if (_exitRequested) return;
                Dispatcher.Invoke(() =>
                {
                    if (generation == _generation && !_switchInFlight && _pendingSwitchTarget == null)
                    {
                        ApplyPayload(t.Result, animate);
                        if (_popup == null || !_popup.IsVisible) TrimMemory();
                    }
                });
            });
        }

        private void TriggerRefreshAsync()
        {
            if (_installing || _refreshInFlight) return;
            long generation = ++_generation;
            _refreshInFlight = true;
            if (_popup != null) _popup.SetRefreshing(true);

            Task.Run(() =>
            {
                try
                {
                    string raw = RunBuddy("status-json --refresh", 35000);
                    return _json.Deserialize<StatusPayload>(raw);
                }
                catch (Exception ex)
                {
                    return new StatusPayload { ok = false, error = ex.Message };
                }
            }).ContinueWith(t =>
            {
                if (_exitRequested) return;
                Dispatcher.Invoke(() =>
                {
                    _refreshInFlight = false;
                    if (_popup != null) _popup.SetRefreshing(false);
                    if (generation != _generation || _switchInFlight)
                    {
                        if (!_switchInFlight) ReloadCachedAsync(false);
                        return;
                    }
                    var res = t.Result;
                    if (res != null && res.ok && string.IsNullOrEmpty(res.error))
                    {
                        ApplyPayload(res, true);
                    }
                    else if (_popup != null && _popup.IsVisible)
                    {
                        _popup.FlashFooter("刷新失败，保留上次数据", true);
                    }
                    if (_popup == null || !_popup.IsVisible) TrimMemory();
                });
            });
        }

        // Serialize changes and coalesce pending clicks. Only display committed state.
        private void RequestSwitchProfile(ProfileRow target)
        {
            if (_installing) return;
            if (target == null || _lastPayload == null || _lastPayload.profiles == null) return;
            if (_lastPayload.active == target.id && _pendingSwitchTarget == null && !_switchInFlight) return;

            ++_generation;
            if (_popup != null && _popup.IsVisible) _popup.FlashFooter("正在切到 " + target.name, false);

            _pendingSwitchTarget = target;
            if (!_switchInFlight)
            {
                DrainSwitchQueue();
            }
        }

        private void DrainSwitchQueue()
        {
            var next = _pendingSwitchTarget;
            if (next == null)
            {
                _switchInFlight = false;
                return;
            }
            _pendingSwitchTarget = null;
            _switchInFlight = true;

            Task.Run(() =>
            {
                try
                {
                    string raw = RunBuddy("set-active \"" + next.id + "\"", 8000);
                    return _json.Deserialize<SwitchResult>(raw);
                }
                catch (Exception ex)
                {
                    return new SwitchResult { ok = false, error = ex.Message };
                }
            }).ContinueWith(t =>
            {
                if (_exitRequested) return;
                Dispatcher.Invoke(() =>
                {
                    if (_pendingSwitchTarget != null)
                    {
                        DrainSwitchQueue();
                        return;
                    }
                    _switchInFlight = false;
                    var res = t.Result;
                    if (res != null && res.ok)
                    {
                        bool hasConflict = res.conflictWith != null && res.conflictWith.Length > 0;
                        string msg = hasConflict
                            ? "已切到 " + res.name + "（撞号告警）"
                            : "已切到 " + res.name + " · 重启 Orca 生效";
                        if (_popup != null && _popup.IsVisible) _popup.FlashFooter(msg, hasConflict || !res.loggedIn);
                        ReloadCachedAsync(false);
                    }
                    else
                    {
                        string error = "切换失败：" + (res != null ? res.error : "未知错误");
                        if (_popup != null && _popup.IsVisible) _popup.FlashFooter(error, true);
                        else _notify.ShowBalloonTip(3000, "CB Switch", error, Forms.ToolTipIcon.Warning);
                        ReloadCachedAsync(false);
                    }
                });
            });
        }

        private void ApplyPayload(StatusPayload data, bool animate)
        {
            if (data != null && data.ok && _lastPayload != null && data.revision < _lastPayload.revision) return;
            if (data != null && data.ok && UseLight(data) != Palette.IsLight)
            {
                Palette.ApplyTheme(UseLight(data));
                if (_popup != null) _popup.ApplyCurrentTheme(null);
            }
            _lastPayload = data;
            if (_popup != null && _popup.IsVisible)
            {
                _popup.RenderData(data, animate, false);
            }
            UpdateTrayVisual(data);
        }

        private void UpdateTrayVisual(StatusPayload data)
        {
            if (_notify == null) return;
            var old = _currentTrayIcon;
            _currentTrayIcon = BuildStatusIcon(data);
            _notify.Icon = _currentTrayIcon;
            if (old != null) old.Dispose();

            string tip = "CB Switch";
            if (data != null && data.ok && data.profiles != null && data.profiles.Length > 0)
            {
                var parts = new List<string>();
                foreach (var p in data.profiles)
                {
                    parts.Add((p.active ? "*" : "") + p.name + " " + FormatBalanceShort(p));
                }
                tip = string.Join(" | ", parts);
                if (tip.Length > 63) tip = tip.Substring(0, 62) + "…";
            }
            _notify.Text = tip;
        }

        private Icon BuildStatusIcon(StatusPayload data)
        {
            int size = 64;
            using (var bmp = new Bitmap(size, size, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.CompositingQuality = CompositingQuality.HighQuality;
                g.Clear(System.Drawing.Color.Transparent);

                if (_baseIconBitmap != null)
                {
                    g.DrawImage(_baseIconBitmap, new System.Drawing.Rectangle(0, 0, size, size));
                }

                // Anomaly badge appears on taskbar icon only when a profile needs attention.
                if (data != null && data.ok && data.profiles != null)
                {
                    bool anyBad = false, anyWarn = false;
                    foreach (var p in data.profiles)
                    {
                        if (p.severity == "error") anyBad = true;
                        else if (p.severity == "warning") anyWarn = true;
                    }
                    if (anyBad || anyWarn)
                    {
                        System.Drawing.Color dot = anyBad
                            ? System.Drawing.Color.FromArgb(0xA8, 0x32, 0x2E)
                            : System.Drawing.Color.FromArgb(0x8E, 0x52, 0x0A);

                        bool taskbarLight = Palette.ReadWindowsTaskbarUseLight();
                        System.Drawing.Color ring = taskbarLight
                            ? System.Drawing.Color.FromArgb(0xF7, 0xF8, 0xF9)
                            : System.Drawing.Color.FromArgb(0x16, 0x18, 0x1B);
                        using (var borderBrush = new SolidBrush(ring))
                        using (var dotBrush = new SolidBrush(dot))
                        {
                            g.FillEllipse(borderBrush, size - 25, size - 25, 24, 24);
                            g.FillEllipse(dotBrush, size - 21, size - 21, 16, 16);
                        }
                    }
                }

                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    using (var tmp = Icon.FromHandle(hIcon))
                    {
                        return (Icon)tmp.Clone();
                    }
                }
                finally
                {
                    DestroyIcon(hIcon);
                }
            }
        }

        private void RenameInTerminal(ProfileRow row)
        {
            if (System.Text.RegularExpressions.Regex.IsMatch(row.id, @"\A[A-Za-z0-9][A-Za-z0-9._-]{0,47}\z"))
                OpenCli("rename " + row.id);
        }

        private void OpenCli() { OpenCli(""); }

        private void OpenCli(string arguments)
        {
            try
            {
                Directory.CreateDirectory(IOPath.Combine(_rootDir, "workspace"));
                Process.Start(new ProcessStartInfo
                {
                    FileName = _cbpickCmd,
                    Arguments = arguments,
                    WorkingDirectory = IOPath.Combine(_rootDir, "workspace"),
                    UseShellExecute = true
                });
            }
            catch (Exception ex) { _notify.ShowBalloonTip(3000, "CB Switch", ex.Message, Forms.ToolTipIcon.Warning); }
        }

        private void ExitApp()
        {
            _exitRequested = true;
            if (_updateTimer!=null) _updateTimer.Stop();
            SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
            if (_settingsWatcher != null) _settingsWatcher.Dispose();
            if (_rootWatcher != null) _rootWatcher.Dispose();
            if (_binWatcher != null) _binWatcher.Dispose();
            if (_signinWatcher != null) _signinWatcher.Dispose();
            foreach (var old in _dynamicMenuItems) old.Dispose();
            _dynamicMenuItems.Clear();
            if (_notify != null)
            {
                _notify.Visible = false;
                _notify.Dispose();
            }
            if (_menu != null) _menu.Dispose();
            if (_currentTrayIcon != null) _currentTrayIcon.Dispose();
            if (_baseIconBitmap != null) _baseIconBitmap.Dispose();
            Shutdown();
        }

        [STAThread]
        public static void Main()
        {
            try { SetProcessDPIAware(); } catch { }
            // Software rendering keeps idle memory low and avoids loading GPU drivers.
            try { RenderOptions.ProcessRenderMode = RenderMode.SoftwareOnly; } catch { }
            bool createdNew;
            using (var mutex = new Mutex(true, @"Local\BuddyProfiles.CBSwitch.Tray", out createdNew))
            {
                if (!createdNew) return;
                var app = new TrayApp();
                app.Run();
            }
        }
    }
}
