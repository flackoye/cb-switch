using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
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

    public static class Palette
    {
        public static bool IsLight { get; private set; }

        // 动态主题色板（Claude 暖米白纸感 / Claude Code 暖炭灰）
        public static MediaColor Paper;
        public static MediaColor CardActive;
        public static MediaColor RowHover;
        public static MediaColor RowError;
        public static MediaColor RowErrorHover;
        public static MediaColor Hairline;
        public static MediaColor HoverBorder;
        public static MediaColor ActiveBorder;
        public static MediaColor ErrorBorder;
        public static MediaColor Ink;
        public static MediaColor Muted;
        public static MediaColor Subtle;
        public static MediaColor Terracotta;
        public static MediaColor TerracottaDark;
        public static MediaColor TerracottaTint;
        public static MediaColor Sage;
        public static MediaColor Amber;
        public static MediaColor Crimson;
        public static double ShadowOpacity;

        public static readonly MediaFontFamily SerifFont = new MediaFontFamily("Newsreader 14pt, Newsreader 14pt CJK, Georgia, Microsoft YaHei UI");
        public static readonly MediaFontFamily MonoFont = new MediaFontFamily("Cascadia Mono, Consolas, Microsoft YaHei UI");
        public static readonly MediaFontFamily SansFont = new MediaFontFamily("Segoe UI Variable Text, Microsoft YaHei UI, Segoe UI");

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
                Paper          = MediaColor.FromRgb(0xFA, 0xF9, 0xF5);
                CardActive     = MediaColor.FromRgb(0xFF, 0xFF, 0xFF);
                RowHover       = MediaColor.FromRgb(0xF1, 0xEE, 0xE6);
                RowError       = MediaColor.FromRgb(0xFB, 0xF1, 0xF0);
                RowErrorHover  = MediaColor.FromRgb(0xF6, 0xE5, 0xE3);
                Hairline       = MediaColor.FromRgb(0xE6, 0xE1, 0xD6);
                HoverBorder    = MediaColor.FromRgb(0xDD, 0xD6, 0xC8);
                ActiveBorder   = MediaColor.FromRgb(0xE3, 0xA8, 0x92);
                ErrorBorder    = MediaColor.FromRgb(0xE8, 0xB8, 0xB3);
                Ink            = MediaColor.FromRgb(0x1F, 0x1E, 0x1D);
                Muted          = MediaColor.FromRgb(0x75, 0x70, 0x67);
                Subtle         = MediaColor.FromRgb(0x96, 0x90, 0x86);
                Terracotta     = MediaColor.FromRgb(0xD9, 0x77, 0x57);
                TerracottaDark = MediaColor.FromRgb(0xB8, 0x51, 0x30);
                TerracottaTint = MediaColor.FromRgb(0xF7, 0xE8, 0xE1);
                Sage           = MediaColor.FromRgb(0x2E, 0x7D, 0x5B);
                Amber          = MediaColor.FromRgb(0xC2, 0x7A, 0x1B);
                Crimson        = MediaColor.FromRgb(0xC0, 0x39, 0x2B);
                ShadowOpacity  = 0.16;
            }
            else
            {
                Paper          = MediaColor.FromRgb(0x21, 0x20, 0x1E);
                CardActive     = MediaColor.FromRgb(0x2B, 0x29, 0x26);
                RowHover       = MediaColor.FromRgb(0x2F, 0x2D, 0x29);
                RowError       = MediaColor.FromRgb(0x36, 0x23, 0x21);
                RowErrorHover  = MediaColor.FromRgb(0x42, 0x29, 0x26);
                Hairline       = MediaColor.FromRgb(0x37, 0x34, 0x2F);
                HoverBorder    = MediaColor.FromRgb(0x49, 0x45, 0x3E);
                ActiveBorder   = MediaColor.FromRgb(0x8E, 0x54, 0x3E);
                ErrorBorder    = MediaColor.FromRgb(0x87, 0x41, 0x39);
                Ink            = MediaColor.FromRgb(0xF0, 0xEC, 0xE4);
                Muted          = MediaColor.FromRgb(0xAB, 0xA4, 0x98);
                Subtle         = MediaColor.FromRgb(0x84, 0x7E, 0x73);
                Terracotta     = MediaColor.FromRgb(0xD9, 0x77, 0x57);
                TerracottaDark = MediaColor.FromRgb(0xE8, 0x96, 0x78);
                TerracottaTint = MediaColor.FromRgb(0x44, 0x2B, 0x22);
                Sage           = MediaColor.FromRgb(0x52, 0xB7, 0x88);
                Amber          = MediaColor.FromRgb(0xE0, 0x9F, 0x3E);
                Crimson        = MediaColor.FromRgb(0xE5, 0x6B, 0x60);
                ShadowOpacity  = 0.44;
            }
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
        private readonly DropShadowEffect _shellShadow;
        private readonly TranslateTransform _slide;
        private readonly ScaleTransform _scale;
        private readonly StackPanel _rowsPanel;
        private readonly TextBlock _totalLbl;
        private readonly TextBlock _totalText;
        private readonly WpfRect _topDivider;
        private readonly WpfRect _bottomDivider;
        private readonly TextBlock _footerStatus;
        private readonly Button _refreshBtn;
        private readonly Button _cliBtn;
        private readonly RotateTransform _refreshSpin;
        private readonly WpfRect _shimmerBar;
        private readonly TranslateTransform _shimmerShift;
        private readonly TextBlock _refreshLabel;
        private readonly Action _onRefresh;
        private readonly Action _onOpenCli;
        private readonly Action<ProfileRow> _onRename;
        private readonly Action<ProfileRow> _onSelectProfile;
        private readonly Action _onHidden;
        private readonly DispatcherTimer _flashTimer;
        private readonly DispatcherTimer _hideTimer;

        private string _baseFooterText = "等待更新";
        private double _displayedTotal = 0;
        private bool _hasDisplayedTotal = false;
        private bool _isClosingAnim = false;
        private bool _isRefreshing = false;
        public int LastHideTick { get; private set; }

        public TrayPopupWindow(string iconPath, Action onRefresh, Action onOpenCli, Action<ProfileRow> onSelectProfile, Action<ProfileRow> onRename, Action onHidden)
        {
            _onRefresh = onRefresh;
            _onOpenCli = onOpenCli;
            _onRename = onRename;
            _onSelectProfile = onSelectProfile;
            _onHidden = onHidden;
            LastHideTick = Environment.TickCount - 10000;

            Title = "CB Switch";
            Width = 320;
            SizeToContent = SizeToContent.Height;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = System.Windows.Media.Brushes.Transparent;
            ShowInTaskbar = false;
            Topmost = true;
            ResizeMode = ResizeMode.NoResize;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);

            _slide = new TranslateTransform(0, 10);
            _scale = new ScaleTransform(0.975, 0.975);
            var tg = new TransformGroup();
            tg.Children.Add(_scale);
            tg.Children.Add(_slide);

            var outer = new Grid { Margin = new Thickness(18) };

            double dpiScale = GetSystemDpiScale();
            double shellStrokeDip = ExactStrokeDip(dpiScale);

            _shellShadow = new DropShadowEffect
            {
                Color = MediaColor.FromRgb(0x10, 0x0F, 0x0E),
                BlurRadius = 22,
                ShadowDepth = 6,
                Direction = 270,
                Opacity = Palette.ShadowOpacity,
                RenderingBias = RenderingBias.Performance
            };

            // 背景与描边分离：绕开 WPF Border.OnRender 在 125%/150%/200% DPI 下左右边粗细不一致的舍入 bug
            _shellWrap = new Grid
            {
                RenderTransform = tg,
                RenderTransformOrigin = new MediaPoint(0.5, 1.0),
                Opacity = 0,
                Effect = _shellShadow,
                UseLayoutRounding = true,
                SnapsToDevicePixels = true
            };

            _shell = new Border
            {
                Background = Palette.Brush(Palette.Paper),
                BorderThickness = new Thickness(0),
                CornerRadius = new CornerRadius(15),
                Padding = new Thickness(16, 14, 16, 12),
                UseLayoutRounding = true,
                SnapsToDevicePixels = true
            };

            _shellStroke = new WpfRect
            {
                RadiusX = 15,
                RadiusY = 15,
                Stroke = Palette.Brush(Palette.Hairline),
                StrokeThickness = shellStrokeDip,
                Fill = System.Windows.Media.Brushes.Transparent,
                IsHitTestVisible = false,
                SnapsToDevicePixels = true
            };

            var rootStack = new StackPanel();

            // Header：左 CB Switch 图标（带微倾斜悬停与点击刷新动效），右 合计 + Newsreader 数字
            var header = new DockPanel { Margin = new Thickness(0, 0, 0, 10), LastChildFill = false };
            var iconScale = new ScaleTransform(1.0, 1.0);
            var iconRotate = new RotateTransform(0);
            var iconTg = new TransformGroup();
            iconTg.Children.Add(iconScale);
            iconTg.Children.Add(iconRotate);

            var iconBorder = new Border
            {
                Width = 22,
                Height = 22,
                VerticalAlignment = VerticalAlignment.Center,
                Cursor = System.Windows.Input.Cursors.Hand,
                RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                RenderTransform = iconTg,
                ToolTip = "CB Switch（点击刷新）"
            };
            if (File.Exists(iconPath))
            {
                try
                {
                    byte[] bytes = File.ReadAllBytes(iconPath);
                    using (var ms = new MemoryStream(bytes))
                    {
                        var bmp = new BitmapImage();
                        bmp.BeginInit();
                        bmp.StreamSource = ms;
                        bmp.DecodePixelWidth = 64;
                        bmp.CacheOption = BitmapCacheOption.OnLoad;
                        bmp.EndInit();
                        bmp.Freeze();
                        var img = new System.Windows.Controls.Image { Source = bmp, Stretch = Stretch.Uniform };
                        RenderOptions.SetBitmapScalingMode(img, BitmapScalingMode.HighQuality);
                        iconBorder.Child = img;
                    }
                }
                catch { }
            }
            iconBorder.MouseEnter += (s, e) =>
            {
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                iconScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.10, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
                iconScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.10, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
                iconRotate.BeginAnimation(RotateTransform.AngleProperty, new DoubleAnimation(-8, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
            };
            iconBorder.MouseLeave += (s, e) =>
            {
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                iconScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
                iconScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
                iconRotate.BeginAnimation(RotateTransform.AngleProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
            };
            iconBorder.MouseLeftButtonUp += (s, e) =>
            {
                if (!_isRefreshing) _onRefresh();
            };
            DockPanel.SetDock(iconBorder, Dock.Left);
            header.Children.Add(iconBorder);

            var totalStack = new StackPanel
            {
                Orientation = System.Windows.Controls.Orientation.Horizontal,
                VerticalAlignment = VerticalAlignment.Center
            };
            _totalLbl = new TextBlock
            {
                Text = "合计",
                FontFamily = Palette.SansFont,
                FontSize = 11,
                Foreground = Palette.Brush(Palette.Subtle),
                VerticalAlignment = VerticalAlignment.Bottom,
                Margin = new Thickness(0, 0, 6, 2)
            };
            _totalText = new TextBlock
            {
                Text = "—",
                FontFamily = Palette.SerifFont,
                FontSize = 18.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = Palette.Brush(Palette.Ink),
                VerticalAlignment = VerticalAlignment.Bottom
            };
            System.Windows.Documents.Typography.SetNumeralAlignment(_totalText, FontNumeralAlignment.Tabular);
            totalStack.Children.Add(_totalLbl);
            totalStack.Children.Add(_totalText);
            DockPanel.SetDock(totalStack, Dock.Right);
            header.Children.Add(totalStack);
            rootStack.Children.Add(header);

            // 分割线 + 刷新 shimmer 微光条
            var dividerGrid = new Grid { Height = 2, Margin = new Thickness(0, 0, 0, 10), ClipToBounds = true };
            _topDivider = new WpfRect { Height = 1, VerticalAlignment = VerticalAlignment.Center, Fill = Palette.Brush(Palette.Hairline) };
            dividerGrid.Children.Add(_topDivider);
            _shimmerShift = new TranslateTransform(-260, 0);
            var shimmerGrad = new System.Windows.Media.LinearGradientBrush
            {
                StartPoint = new MediaPoint(0, 0),
                EndPoint = new MediaPoint(1, 0)
            };
            shimmerGrad.GradientStops.Add(new GradientStop(MediaColor.FromArgb(0, 0xD9, 0x77, 0x57), 0.0));
            shimmerGrad.GradientStops.Add(new GradientStop(MediaColor.FromArgb(220, 0xD9, 0x77, 0x57), 0.5));
            shimmerGrad.GradientStops.Add(new GradientStop(MediaColor.FromArgb(0, 0xD9, 0x77, 0x57), 1.0));
            shimmerGrad.Freeze();
            _shimmerBar = new WpfRect
            {
                Width = 110,
                Height = 2,
                HorizontalAlignment = System.Windows.HorizontalAlignment.Left,
                Fill = shimmerGrad,
                Opacity = 0,
                RenderTransform = _shimmerShift
            };
            dividerGrid.Children.Add(_shimmerBar);
            rootStack.Children.Add(dividerGrid);

            // 账号行列表
            _rowsPanel = new StackPanel { Margin = new Thickness(0, 0, 0, 10) };
            rootStack.Children.Add(_rowsPanel);

            // 底部分割线
            _bottomDivider = new WpfRect { Height = 1, Fill = Palette.Brush(Palette.Hairline), Margin = new Thickness(0, 0, 0, 8) };
            rootStack.Children.Add(_bottomDivider);

            // Footer：左更新时间/状态闪提示，右 刷新 + 终端
            var footer = new DockPanel { LastChildFill = true };
            var acts = new StackPanel { Orientation = System.Windows.Controls.Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            _refreshSpin = new RotateTransform(0);
            var refreshIcon = new TextBlock
            {
                Text = "↻",
                FontFamily = Palette.SansFont,
                FontSize = 12,
                RenderTransform = _refreshSpin,
                RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                Margin = new Thickness(0, -1, 4, 0),
                VerticalAlignment = VerticalAlignment.Center
            };
            _refreshLabel = new TextBlock
            {
                Text = "刷新",
                FontFamily = Palette.SansFont,
                FontSize = 11,
                VerticalAlignment = VerticalAlignment.Center
            };
            var refreshContent = new StackPanel { Orientation = System.Windows.Controls.Orientation.Horizontal };
            refreshContent.Children.Add(refreshIcon);
            refreshContent.Children.Add(_refreshLabel);
            _refreshBtn = MakeFooterButton(refreshContent);
            _refreshBtn.Click += (s, e) => { if (!_isRefreshing) _onRefresh(); };

            _cliBtn = MakeFooterButton(new TextBlock
            {
                Text = "终端",
                FontFamily = Palette.SansFont,
                FontSize = 11,
                VerticalAlignment = VerticalAlignment.Center
            });
            _cliBtn.Margin = new Thickness(2, 0, 0, 0);
            _cliBtn.Click += (s, e) => { HideAnimated(); _onOpenCli(); };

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
            footer.Children.Add(_footerStatus);
            rootStack.Children.Add(footer);

            _shell.Child = rootStack;
            _shellWrap.Children.Add(_shell);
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

            _hideTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(145) };
            _hideTimer.Tick += (s, e) =>
            {
                _hideTimer.Stop();
                _isClosingAnim = false;
                Hide();
                // 隐藏后清空行元素，立即停掉呼吸点等常驻动画时钟，零后台 CPU 消耗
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
            };
        }

        private ControlTemplate BuildFooterButtonTemplate()
        {
            var tpl = new ControlTemplate(typeof(Button));
            var bd = new FrameworkElementFactory(typeof(Border), "bd");
            bd.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Button.BackgroundProperty));
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(6));
            bd.SetValue(Border.PaddingProperty, new TemplateBindingExtension(Button.PaddingProperty));
            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(HorizontalAlignmentProperty, System.Windows.HorizontalAlignment.Center);
            cp.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            bd.AppendChild(cp);
            tpl.VisualTree = bd;

            var hoverTrigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hoverTrigger.Setters.Add(new Setter(Border.BackgroundProperty, Palette.Brush(Palette.RowHover), "bd"));
            hoverTrigger.Setters.Add(new Setter(Control.ForegroundProperty, Palette.Brush(Palette.Ink)));
            tpl.Triggers.Add(hoverTrigger);
            return tpl;
        }

        private Button MakeFooterButton(object content)
        {
            var btn = new Button
            {
                Content = content,
                Background = System.Windows.Media.Brushes.Transparent,
                BorderThickness = new Thickness(0),
                Foreground = Palette.Brush(Palette.Muted),
                Padding = new Thickness(7, 4, 7, 4),
                Cursor = System.Windows.Input.Cursors.Hand,
                Focusable = false,
                Template = BuildFooterButtonTemplate()
            };
            return btn;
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
            // 取最接近 1 DIP 的整数物理像素（100%/125% -> 1px，150%/200% -> 2px），保证四边绝对等宽
            double px = Math.Max(1.0, Math.Round(1.0 * dpiScale));
            return px / dpiScale;
        }

        public void ApplyCurrentTheme(StatusPayload currentData)
        {
            _shell.Background = Palette.Brush(Palette.Paper);
            _shellStroke.Stroke = Palette.Brush(Palette.Hairline);
            _shellStroke.StrokeThickness = ExactStrokeDip(GetCurrentDpiScale());
            _shellShadow.Opacity = Palette.ShadowOpacity;
            _totalLbl.Foreground = Palette.Brush(Palette.Subtle);
            _totalText.Foreground = Palette.Brush(Palette.Ink);
            _topDivider.Fill = Palette.Brush(Palette.Hairline);
            _bottomDivider.Fill = Palette.Brush(Palette.Hairline);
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

                _shimmerBar.BeginAnimation(OpacityProperty, new DoubleAnimation(0.95, TimeSpan.FromMilliseconds(160)));
                var slide = new DoubleAnimation(-120, 290, TimeSpan.FromMilliseconds(850))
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
                _shimmerBar.BeginAnimation(OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(220)));
            }
        }

        public void FlashFooter(string text, bool isAlert)
        {
            _flashTimer.Stop();
            _footerStatus.Foreground = Palette.Brush(isAlert ? Palette.TerracottaDark : Palette.Sage);
            _footerStatus.Text = text;
            _flashTimer.Start();
        }

        public void RenderData(StatusPayload data, bool animateNumbers, bool staggerRows)
        {
            if (data == null || !data.ok)
            {
                _totalText.Text = "—";
                _rowsPanel.Children.Clear();
                _rowsPanel.Children.Add(new TextBlock
                {
                    Text = data != null && !string.IsNullOrEmpty(data.error) ? data.error : "读取状态失败",
                    FontFamily = Palette.SansFont,
                    FontSize = 12,
                    Foreground = Palette.Brush(Palette.Crimson),
                    Margin = new Thickness(4, 6, 4, 6)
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
                _baseFooterText = data.signinMode == "off" ? "本地模式" : "尚未刷新";
            }
            if (!_flashTimer.IsEnabled)
            {
                _footerStatus.Foreground = Palette.Brush(Palette.Subtle);
                _footerStatus.Text = _baseFooterText;
            }

            _totalLbl.Text = data.total.HasValue && data.profiles != null && data.counted < data.profiles.Length
                ? "合计 " + data.counted + "/" + data.profiles.Length : "合计";
            if (data.total.HasValue)
            {
                double target = data.total.Value;
                if (animateNumbers && _hasDisplayedTotal && Math.Abs(target - _displayedTotal) > 0.001)
                {
                    AnimateNumber(_totalText, _displayedTotal, target);
                }
                else
                {
                    _totalText.Text = FormatCredit(target);
                }
                _displayedTotal = target;
                _hasDisplayedTotal = true;
            }
            else
            {
                _totalText.Text = "—";
                _hasDisplayedTotal = false;
            }

            _rowsPanel.Children.Clear();
            var list = data.profiles ?? new ProfileRow[0];
            for (int i = 0; i < list.Length; i++)
            {
                var card = BuildAccountRow(list[i], i < list.Length - 1, staggerRows ? i : -1);
                _rowsPanel.Children.Add(card);
            }
        }

        private void AnimateNumber(TextBlock tb, double from, double to)
        {
            var sw = Stopwatch.StartNew();
            const double durMs = 380.0;
            var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(16) };
            timer.Tick += (s, e) =>
            {
                double p = Math.Min(1.0, sw.Elapsed.TotalMilliseconds / durMs);
                double ease = 1.0 - Math.Pow(1.0 - p, 3);
                tb.Text = FormatCredit(from + (to - from) * ease);
                if (p >= 1.0) timer.Stop();
            };
            timer.Start();
        }

        private static string FormatCredit(double val)
        {
            if (Math.Abs(val - Math.Round(val)) < 0.005) return ((long)Math.Round(val)).ToString();
            return val.ToString("0.00");
        }

        private UIElement BuildAccountRow(ProfileRow r, bool addGap, int staggerIndex)
        {
            bool isBad = r.severity == "error";
            bool isLow = !isBad && r.low;
            bool isWarn = r.severity == "warning";

            MediaColor dotColor = isBad ? Palette.Crimson : (isWarn ? Palette.Amber : (r.active ? Palette.Terracotta : Palette.Sage));
            MediaColor bgColor = isBad ? Palette.RowError : (r.active ? Palette.CardActive : Colors.Transparent);
            MediaColor borderColor = isBad ? Palette.ErrorBorder : (r.active ? Palette.ActiveBorder : Colors.Transparent);

            var bgBrush = new MediaSolidBrush(bgColor);
            var borderBrush = new MediaSolidBrush(borderColor);
            double strokeDip = ExactStrokeDip(GetCurrentDpiScale());
            var rowScale = new ScaleTransform(1.0, 1.0);
            var rowLift = new TranslateTransform(0, staggerIndex >= 0 ? 8 : 0);
            var rowTg = new TransformGroup();
            rowTg.Children.Add(rowScale);
            rowTg.Children.Add(rowLift);

            // 背景 Border 与圆角描边 Rectangle 分离：避免 WPF Border 在 125%/150%/200% DPI 下左右边粗细不一致
            var card = new Grid
            {
                Margin = new Thickness(0, 1, 0, addGap ? 6 : 1),
                Cursor = System.Windows.Input.Cursors.Hand,
                UseLayoutRounding = true,
                SnapsToDevicePixels = true,
                RenderTransform = rowTg,
                RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                Opacity = staggerIndex >= 0 ? 0 : 1
            };

            string detail = r.name + " · " + BuildSubText(r, isBad, isLow);
            if (r.sampledAt > 0) detail += "\n余额记录  " + DateTimeOffset.FromUnixTimeMilliseconds(r.sampledAt).ToLocalTime().ToString("MM-dd HH:mm:ss");
            if (r.blockedReason == "uid_mismatch" || r.blockedReason == "duplicate_uid") detail += "\n终端 → 管理 → 登录修复";
            card.ToolTip = detail + "\n右键在终端改名";
            card.MouseRightButtonUp += (s, e) => { e.Handled = true; HideAnimated(); _onRename(r); };

            var cardBg = new Border
            {
                Background = bgBrush,
                BorderThickness = new Thickness(0),
                CornerRadius = new CornerRadius(11),
                SnapsToDevicePixels = true
            };
            card.Children.Add(cardBg);

            // 层叠容器：底为鼠标追光径向柔光（圆角几何单独裁剪），上为左侧陶土橙细竖条 + 内容
            var layer = new Grid();

            // 光标跟随的极淡暖陶土柔光
            var spotlightBrush = new System.Windows.Media.RadialGradientBrush
            {
                RadiusX = 0.55,
                RadiusY = 1.15,
                GradientOrigin = new MediaPoint(0.5, 0.5),
                Center = new MediaPoint(0.5, 0.5)
            };
            MediaColor spotColor = isBad
                ? MediaColor.FromArgb(26, 0xC0, 0x39, 0x2B)
                : MediaColor.FromArgb(24, 0xD9, 0x77, 0x57);
            spotlightBrush.GradientStops.Add(new GradientStop(spotColor, 0.0));
            spotlightBrush.GradientStops.Add(new GradientStop(MediaColor.FromArgb(0, spotColor.R, spotColor.G, spotColor.B), 1.0));
            double innerRadius = Math.Max(0, 11.0 - strokeDip);
            var spotlightClip = new RectangleGeometry(new Rect(0, 0, 0, 0), innerRadius, innerRadius);
            var spotlight = new WpfRect
            {
                Fill = spotlightBrush,
                Clip = spotlightClip,
                Opacity = 0,
                IsHitTestVisible = false
            };
            layer.SizeChanged += (s, e) =>
            {
                double inset = strokeDip;
                spotlightClip.Rect = new Rect(
                    inset,
                    inset,
                    Math.Max(0, e.NewSize.Width - inset * 2.0),
                    Math.Max(0, e.NewSize.Height - inset * 2.0));
            };
            layer.Children.Add(spotlight);

            // 左侧陶土橙指示细竖条
            var accentBar = new Border
            {
                Width = 2.5,
                Height = r.active ? 22 : 0,
                CornerRadius = new CornerRadius(2),
                Background = Palette.Brush(isBad ? Palette.Crimson : Palette.Terracotta),
                HorizontalAlignment = System.Windows.HorizontalAlignment.Left,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(5, 0, 0, 0),
                Opacity = r.active ? 0.95 : 0,
                IsHitTestVisible = false
            };
            layer.Children.Add(accentBar);

            var grid = new Grid { Margin = new Thickness(14, 10, 14, 10) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var left = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            var nameLine = new StackPanel { Orientation = System.Windows.Controls.Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            var dotWrap = new Grid { Width = 10, Height = 10, Margin = new Thickness(0, 1, 7, 0), VerticalAlignment = VerticalAlignment.Center };
            var dot = new Ellipse { Width = 7, Height = 7, Fill = Palette.Brush(dotColor), HorizontalAlignment = System.Windows.HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            dotWrap.Children.Add(dot);

            if (r.active && !isBad)
            {
                var halo = new Ellipse
                {
                    Width = 7,
                    Height = 7,
                    Fill = Palette.Brush(dotColor),
                    Opacity = 0.45,
                    RenderTransformOrigin = new MediaPoint(0.5, 0.5),
                    RenderTransform = new ScaleTransform(1, 1)
                };
                dotWrap.Children.Insert(0, halo);
                var hs = (ScaleTransform)halo.RenderTransform;
                var pulseS = new DoubleAnimation(1.0, 2.1, TimeSpan.FromSeconds(1.8)) { RepeatBehavior = RepeatBehavior.Forever, EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } };
                var pulseO = new DoubleAnimation(0.5, 0.0, TimeSpan.FromSeconds(1.8)) { RepeatBehavior = RepeatBehavior.Forever, EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } };
                hs.BeginAnimation(ScaleTransform.ScaleXProperty, pulseS);
                hs.BeginAnimation(ScaleTransform.ScaleYProperty, pulseS);
                halo.BeginAnimation(OpacityProperty, pulseO);
            }
            nameLine.Children.Add(dotWrap);

            nameLine.Children.Add(new TextBlock
            {
                MaxWidth = r.active ? 87 : 124,
                TextTrimming = TextTrimming.CharacterEllipsis,
                Text = r.name,
                FontFamily = Palette.SerifFont,
                FontSize = 14.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = Palette.Brush(Palette.Ink),
                VerticalAlignment = VerticalAlignment.Center
            });

            if (r.active)
            {
                nameLine.Children.Add(new Border
                {
                    Background = Palette.Brush(Palette.TerracottaTint),
                    CornerRadius = new CornerRadius(999),
                    Padding = new Thickness(6, 1, 6, 1),
                    Margin = new Thickness(7, 1, 0, 0),
                    VerticalAlignment = VerticalAlignment.Center,
                    Child = new TextBlock
                    {
                        Text = "当前",
                        FontFamily = Palette.SansFont,
                        FontSize = 9.5,
                        FontWeight = FontWeights.SemiBold,
                        Foreground = Palette.Brush(Palette.TerracottaDark)
                    }
                });
            }
            left.Children.Add(nameLine);

            left.Children.Add(new TextBlock
            {
                Text = BuildSubText(r, isBad, isLow),
                FontFamily = Palette.SansFont,
                FontSize = 10.5,
                Foreground = Palette.Brush(isBad ? Palette.Crimson : (isLow ? Palette.Amber : Palette.Muted)),
                Margin = new Thickness(17, 2, 0, 0)
            });
            Grid.SetColumn(left, 0);
            grid.Children.Add(left);

            var rightBrush = new MediaSolidBrush(isLow ? Palette.Amber : Palette.Ink);
            var rightTb = new TextBlock
            {
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(12, 0, 0, 0)
            };
            if (isBad && !r.balanceOk)
            {
                rightTb.Text = r.balanceStatus == "auth_rejected" ? "401"
                    : r.blockedReason == "duplicate_uid" ? "撞号"
                    : r.blockedReason == "expired" || r.balanceStatus == "expired" ? "过期"
                    : r.blockedReason == "logged_out" ? "已登出"
                    : !r.loggedIn ? "未登录"
                    : "异常";
                rightTb.FontFamily = Palette.SansFont;
                rightTb.FontSize = 12;
                rightTb.FontWeight = FontWeights.SemiBold;
                rightTb.Foreground = Palette.Brush(Palette.Crimson);
            }
            else if (r.balanceOk && r.balance.HasValue)
            {
                rightTb.Text = FormatCredit(r.balance.Value);
                rightTb.FontFamily = Palette.MonoFont;
                rightTb.FontSize = 15;
                rightTb.FontWeight = FontWeights.SemiBold;
                rightTb.Foreground = rightBrush;
                System.Windows.Documents.Typography.SetNumeralAlignment(rightTb, FontNumeralAlignment.Tabular);
            }
            else
            {
                rightTb.Text = r.balanceStatus == "network" ? "离线" : "—";
                rightTb.FontFamily = Palette.SansFont;
                rightTb.FontSize = 12;
                rightTb.Foreground = Palette.Brush(Palette.Subtle);
            }
            Grid.SetColumn(rightTb, 1);
            grid.Children.Add(rightTb);

            layer.Children.Add(grid);
            card.Children.Add(layer);

            var cardStroke = new WpfRect
            {
                RadiusX = 11,
                RadiusY = 11,
                Stroke = borderBrush,
                StrokeThickness = strokeDip,
                Fill = System.Windows.Media.Brushes.Transparent,
                IsHitTestVisible = false,
                SnapsToDevicePixels = true
            };
            card.Children.Add(cardStroke);

            // 细腻微交互：微浮起 + 左侧细竖条滑出 + 暖纸追光 + 数字轻变暖色
            MediaColor hoverBg = isBad ? Palette.RowErrorHover : (r.active ? Palette.CardActive : Palette.RowHover);
            MediaColor hoverBorder = isBad ? Palette.ErrorBorder : (r.active ? Palette.Terracotta : Palette.HoverBorder);
            MediaColor baseRightColor = isLow ? Palette.Amber : Palette.Ink;
            MediaColor hoverRightColor = isLow ? Palette.Amber : Palette.TerracottaDark;

            card.MouseEnter += (s, e) =>
            {
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                bgBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(hoverBg, TimeSpan.FromMilliseconds(130)));
                borderBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(hoverBorder, TimeSpan.FromMilliseconds(150)));
                rowLift.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(-1.2, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
                spotlight.BeginAnimation(OpacityProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(180)));
                if (!r.active)
                {
                    accentBar.BeginAnimation(FrameworkElement.HeightProperty, new DoubleAnimation(18, TimeSpan.FromMilliseconds(180)) { EasingFunction = ease });
                    accentBar.BeginAnimation(OpacityProperty, new DoubleAnimation(0.75, TimeSpan.FromMilliseconds(160)));
                }
                if (r.balanceOk)
                {
                    rightBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(hoverRightColor, TimeSpan.FromMilliseconds(140)));
                }
            };
            card.MouseMove += (s, e) =>
            {
                if (card.ActualWidth > 0 && card.ActualHeight > 0)
                {
                    var pt = e.GetPosition(card);
                    var norm = new MediaPoint(pt.X / card.ActualWidth, pt.Y / card.ActualHeight);
                    spotlightBrush.Center = norm;
                    spotlightBrush.GradientOrigin = norm;
                }
            };
            card.MouseLeave += (s, e) =>
            {
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                bgBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(bgColor, TimeSpan.FromMilliseconds(160)));
                borderBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(borderColor, TimeSpan.FromMilliseconds(170)));
                rowLift.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
                rowScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(120)));
                rowScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(120)));
                spotlight.BeginAnimation(OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(220)));
                if (!r.active)
                {
                    accentBar.BeginAnimation(FrameworkElement.HeightProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(160)) { EasingFunction = ease });
                    accentBar.BeginAnimation(OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(140)));
                }
                if (r.balanceOk)
                {
                    rightBrush.BeginAnimation(MediaSolidBrush.ColorProperty, new ColorAnimation(baseRightColor, TimeSpan.FromMilliseconds(160)));
                }
            };
            card.MouseLeftButtonDown += (s, e) =>
            {
                rowScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(0.98, TimeSpan.FromMilliseconds(75)));
                rowScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(0.98, TimeSpan.FromMilliseconds(75)));
            };
            card.MouseLeftButtonUp += (s, e) =>
            {
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                rowScale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(140)) { EasingFunction = ease });
                rowScale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1.0, TimeSpan.FromMilliseconds(140)) { EasingFunction = ease });
                _onSelectProfile(r);
            };

            // 入场错峰轻浮
            if (staggerIndex >= 0)
            {
                var delay = TimeSpan.FromMilliseconds(35 + staggerIndex * 45);
                var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
                card.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(210)) { BeginTime = delay, EasingFunction = ease });
                rowLift.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(8, 0, TimeSpan.FromMilliseconds(230)) { BeginTime = delay, EasingFunction = ease });
            }

            return card;
        }

        private static string BuildSubText(ProfileRow r, bool isBad, bool isLow)
        {
            if (r.blockedReason == "name_collision") return "签到账号同名冲突";
            if (r.blockedReason == "invalid_auth") return "凭据损坏 · 请点终端重登";
            if (r.balanceStatus == "mismatch") return "快照身份不符";
            if (r.blockedReason == "duplicate_uid") return "与 " + string.Join(",", r.conflictWith ?? new string[0]) + " 撞号";
            if (r.blockedReason == "uid_mismatch") return "身份与绑定不符";
            if (r.blockedReason == "logged_out") return "已登出 · 请点终端重登";
            if (r.blockedReason == "expired" || r.balanceStatus == "expired") return "凭据已过期 · 请重登";
            if (r.balanceStatus == "auth_rejected") return "凭据失效 · 请点终端重登";
            if (!r.loggedIn) return "未登录 · 请点终端登录";
            if (r.signinError) return (r.todaySigned ? "已签 · 检查异常 " : "签到异常 · ") + (string.IsNullOrEmpty(r.signinResult) ? "请检查" : r.signinResult);
            if (r.stale && r.sampledAt > 0) return "缓存 · " + DateTimeOffset.FromUnixTimeMilliseconds(r.sampledAt).ToLocalTime().ToString("MM-dd HH:mm");
            if (r.balanceStatus == "network") return "网络波动 · 未判掉线";
            if (r.balanceStatus == "forbidden") return "余额查询无权限";
            if (r.balanceStatus == "missing") return "快照不存在";
            if (isLow) return "积分偏低" + (r.streakDays.HasValue ? " · " + r.streakDays.Value + "天" : "");

            if (!r.signinEnabled) return "签到未启用";
            var parts = new List<string>();
            parts.Add(r.todaySigned ? "✓ 已签" : "待签到");
            if (r.streakDays.HasValue) parts.Add(r.streakDays.Value + "天");
            return string.Join(" · ", parts);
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
                _slide.Y = 12;
                _scale.ScaleX = 0.97;
                _scale.ScaleY = 0.97;
                Show();
            }
            _shellStroke.StrokeThickness = ExactStrokeDip(GetCurrentDpiScale());
            UpdateLayout();
            PositionAboveTaskbar();
            Activate();

            var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
            _shellWrap.BeginAnimation(OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(190)) { EasingFunction = ease });
            _slide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(230)) { EasingFunction = ease });
            _scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(230)) { EasingFunction = ease });
            _scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(230)) { EasingFunction = ease });
        }

        public void HideAnimated()
        {
            if (!IsVisible || _isClosingAnim) return;
            _isClosingAnim = true;
            var ease = new CubicEase { EasingMode = EasingMode.EaseIn };
            _shellWrap.BeginAnimation(OpacityProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(130)) { EasingFunction = ease });
            _slide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(8, TimeSpan.FromMilliseconds(130)) { EasingFunction = ease });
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

            double targetLeft = mx - ActualWidth / 2.0;
            if (targetLeft + ActualWidth > waRight + 10) targetLeft = waRight - ActualWidth + 10;
            if (targetLeft < waLeft - 10) targetLeft = waLeft - 10;

            double targetTop = waBottom - ActualHeight + 10;
            if (targetTop < waTop) targetTop = waTop;

            Left = Math.Round(targetLeft);
            Top = Math.Round(targetTop);
        }
    }

    public class TrayApp : System.Windows.Application
    {
        private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunRegName = "CBSwitchTray";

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
                        // 预缩放到 64x64，减少常驻位图内存（托盘图标仅需 <=64px）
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

        private bool IsAutostartEnabled()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunRegPath, false))
                {
                    return key != null && String.Equals((key.GetValue(RunRegName) as string ?? "").Trim('"'),
                        IOPath.Combine(_binDir, "cb_tray.exe"), StringComparison.OrdinalIgnoreCase);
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
                    if (key.GetValue(RunRegName) != null)
                    {
                        if (!IsAutostartEnabled())
                        {
                            _notify.ShowBalloonTip(3000, "CB Switch", "已保留其他安装的自启项", Forms.ToolTipIcon.Warning);
                            return;
                        }
                        key.DeleteValue(RunRegName, false);
                        if (_popup != null && _popup.IsVisible) _popup.FlashFooter("已关闭开机自启", false);
                    }
                    else
                    {
                        string exePath = Process.GetCurrentProcess().MainModule.FileName;
                        key.SetValue(RunRegName, "\"" + exePath + "\"");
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
                _popup = new TrayPopupWindow(_iconPath, TriggerRefreshAsync, OpenCli, RequestSwitchProfile, RenameInTerminal, TrimMemory);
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
                    ? ((long)Math.Round(p.balance.Value)).ToString()
                    : p.balance.Value.ToString("0.00");
            }
            if (p.balanceStatus == "auth_rejected") return "401";
            if (p.blockedReason == "expired" || p.balanceStatus == "expired") return "过期";
            if (p.blockedReason == "logged_out") return "已登出";
            if (!p.loggedIn) return "未登录";
            if (p.balanceStatus == "network") return "离线";
            return "—";
        }

        protected override void OnStartup(StartupEventArgs e)
        {
            base.OnStartup(e);
            Palette.ApplyTheme(Palette.ReadWindowsAppsUseLight());
            SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;

            _menu = new Forms.ContextMenuStrip();
            _menu.Items.Add("刷新余额", null, (s, ev) => TriggerRefreshAsync());
            _menu.Items.Add("账号管理", null, (s, ev) => OpenCli());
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
                // 防抖：点击托盘图标触发 Deactivated 关闭后 220ms 内不再重新弹开
                if (_popup != null)
                {
                    int elapsed = unchecked(Environment.TickCount - _popup.LastHideTick);
                    if (elapsed >= 0 && elapsed < 220) return;
                }

                var popup = EnsurePopup();
                popup.ShowNearTray(_lastPayload);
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
                if (light != Palette.IsLight)
                {
                    Palette.ApplyTheme(light);
                    if (_popup != null) _popup.ApplyCurrentTheme(_popup.IsVisible ? _lastPayload : null);
                }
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
            if (_refreshInFlight) return;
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

                if (data != null && data.ok && data.profiles != null)
                {
                    bool anyBad = false, anyWarn = false;
                    foreach (var p in data.profiles)
                    {
                        bool bad = p.severity == "error";
                        bool warn = p.severity == "warning";
                        if (bad) anyBad = true;
                        else if (warn) anyWarn = true;
                    }
                    System.Drawing.Color dot = anyBad
                        ? System.Drawing.Color.FromArgb(0xC0, 0x39, 0x2B)
                        : anyWarn
                            ? System.Drawing.Color.FromArgb(0xD9, 0x77, 0x57)
                            : System.Drawing.Color.FromArgb(0x2E, 0x7D, 0x5B);

                    bool taskbarLight = Palette.ReadWindowsTaskbarUseLight();
                    System.Drawing.Color ring = taskbarLight
                        ? System.Drawing.Color.FromArgb(0xFA, 0xF9, 0xF5)
                        : System.Drawing.Color.FromArgb(0x21, 0x20, 0x1E);
                    using (var borderBrush = new SolidBrush(ring))
                    using (var dotBrush = new SolidBrush(dot))
                    {
                        g.FillEllipse(borderBrush, size - 25, size - 25, 24, 24);
                        g.FillEllipse(dotBrush, size - 21, size - 21, 16, 16);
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
            // 强制软件渲染：避免加载 Intel/NVIDIA GPU 驱动与 D3D9on12 着色器（内存可省 120MB+，减少 20+ 后台线程）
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
