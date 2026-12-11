using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace StudyReviewDesktop
{
    internal static class WindowFrame
    {
        // Match the WebView header's surface, text and outline in workspace.css.
        internal static Color Surface(bool dark) => dark ? Color.FromArgb(28, 37, 32) : Color.White;
        internal static Color TextColor(bool dark) => dark ? Color.FromArgb(220, 233, 223) : Color.FromArgb(41, 59, 48);
        internal static Color Outline(bool dark) => dark ? Color.FromArgb(53, 75, 60) : Color.FromArgb(220, 230, 219);

        internal static void Bind(Form window, Func<bool> isDark)
        {
            window.HandleCreated += (sender, e) => Apply(window, isDark(), false);
            window.Activated += (sender, e) => Apply(window, isDark(), true);
            window.Deactivate += (sender, e) => Apply(window, isDark(), false);
            window.SystemColorsChanged += (sender, e) => Apply(window, isDark(), Form.ActiveForm == window);
        }

        internal static void Apply(Form window, bool dark, bool active)
        {
            if (!window.IsHandleCreated || window.IsDisposed || window.Disposing) return;
            bool system = SystemInformation.HighContrast;
            const int systemDefault = -1; // DWMWA_COLOR_DEFAULT
            const int immersiveDark = 20, borderColor = 34, captionColor = 35, textColor = 36;
            IntPtr handle = window.Handle;
            // Older Windows builds decline unsupported attributes and keep their native frame.
            SetAttribute(handle, immersiveDark, dark && !system ? 1 : 0, sizeof(int));
            SetAttribute(handle, captionColor, system ? systemDefault : ColorTranslator.ToWin32(Surface(dark)), sizeof(int));
            SetAttribute(handle, textColor, system || !active ? systemDefault : ColorTranslator.ToWin32(TextColor(dark)), sizeof(int));
            SetAttribute(handle, borderColor, system || !active ? systemDefault : ColorTranslator.ToWin32(Outline(dark)), sizeof(int));
        }

        [DllImport("dwmapi.dll", EntryPoint = "DwmSetWindowAttribute")]
        private static extern int SetAttribute(IntPtr window, int attribute, in int value, int size);
    }
}
