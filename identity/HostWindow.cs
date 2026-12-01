using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using FILETIME = System.Runtime.InteropServices.ComTypes.FILETIME;

namespace ContextViewer.Identity
{
    internal sealed class HostWindow
    {
        private const string PackageFamily = "OpenAI.Codex_2p2nqsd0c76g0";
        internal readonly IntPtr Handle;
        internal readonly uint ProcessId;
        internal readonly ulong Started;
        private readonly uint thread;

        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint kind);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out uint value, int size);
        [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll")] private static extern bool GetProcessTimes(IntPtr process, out FILETIME created, out FILETIME exited, out FILETIME kernel, out FILETIME user);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern int GetPackageFamilyName(IntPtr process, ref uint size, StringBuilder value);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder value, ref uint size);

        private HostWindow(IntPtr handle, uint process, ulong started, uint threadId)
        {
            Handle = handle;
            ProcessId = process;
            Started = started;
            thread = threadId;
        }

        internal static IntPtr ParseHandle(string value)
        {
            long handle;
            if (value == null || !value.StartsWith("0x", StringComparison.Ordinal) ||
                !Int64.TryParse(value.Substring(2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out handle) || handle <= 0)
                return IntPtr.Zero;
            return new IntPtr(handle);
        }

        internal static HostWindow Inspect(IntPtr window)
        {
            uint cloak;
            if (window == IntPtr.Zero || GetAncestor(window, 2) != window || !IsWindowVisible(window) || IsIconic(window) ||
                DwmGetWindowAttribute(window, 14, out cloak, sizeof(uint)) != 0 || cloak != 0) return null;
            uint pid;
            var tid = GetWindowThreadProcessId(window, out pid);
            if (tid == 0) return null;
            var process = OpenProcess(0x1000, false, pid);
            if (process == IntPtr.Zero) return null;
            try
            {
                uint size = 256;
                var package = new StringBuilder((int)size);
                if (GetPackageFamilyName(process, ref size, package) != 0 || package.ToString() != PackageFamily) return null;
                size = 1024;
                var image = new StringBuilder((int)size);
                if (!QueryFullProcessImageName(process, 0, image, ref size) ||
                    !image.ToString().EndsWith("\\ChatGPT.exe", StringComparison.OrdinalIgnoreCase)) return null;
                FILETIME created, exited, kernel, user;
                if (!GetProcessTimes(process, out created, out exited, out kernel, out user)) return null;
                ulong started = ((ulong)(uint)created.dwHighDateTime << 32) | (uint)created.dwLowDateTime;
                uint afterPid;
                if (GetWindowThreadProcessId(window, out afterPid) != tid || afterPid != pid) return null;
                return new HostWindow(window, pid, started, tid);
            }
            finally { CloseHandle(process); }
        }

        internal bool IsCurrent()
        {
            var current = Inspect(Handle);
            return current != null && current.ProcessId == ProcessId && current.Started == Started && current.thread == thread;
        }
    }
}
