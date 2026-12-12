@echo off
setlocal
title IISPP GradBooth - Windows Canon Camera Bridge
set "GB_BAT=%~f0"
echo Starting IISPP GradBooth Windows Canon Camera Bridge (No Install)...
echo Keep this window open while using GradBooth in Microsoft Edge.
echo.
powershell -MTA -NoProfile -ExecutionPolicy Bypass -Command "$c=[IO.File]::ReadAllText($env:GB_BAT,[Text.Encoding]::UTF8); $m='#__PS_'+'START__'; $i=$c.IndexOf($m); if($i -lt 0){throw 'Script marker not found'}; iex $c.Substring($i+$m.Length)"
if errorlevel 1 (
  echo.
  echo Bridge exited with an error.
  pause
)
exit /b
#__PS_START__
$ErrorActionPreference = "Stop"

$cs = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace GradBoothWindowsBridge
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPERTYKEY
    {
        public Guid fmtid;
        public uint pid;
        public PROPERTYKEY(Guid f, uint p)
        {
            fmtid = f;
            pid = p;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROPVARIANT
    {
        public ushort vt;
        public ushort wReserved1;
        public ushort wReserved2;
        public ushort wReserved3;
        public IntPtr p1;
        public IntPtr p2;

        public const ushort VT_EMPTY = 0;
        public const ushort VT_UNKNOWN = 13;
        public const ushort VT_UI1 = 17;
        public const ushort VT_UI4 = 19;
        public const ushort VT_UI8 = 21;
        public const ushort VT_LPWSTR = 31;
        public const ushort VT_CLSID = 72;
        public const ushort VT_VECTOR = 0x1000;

        [DllImport("ole32.dll")]
        public static extern int PropVariantClear(ref PROPVARIANT pvar);

        public static PROPVARIANT FromUInt32(uint val)
        {
            PROPVARIANT pv = new PROPVARIANT();
            pv.vt = VT_UI4;
            pv.p1 = new IntPtr(unchecked((int)val));
            return pv;
        }

        public static PROPVARIANT FromUInt64(ulong val)
        {
            PROPVARIANT pv = new PROPVARIANT();
            pv.vt = VT_UI8;
            if (IntPtr.Size == 8)
            {
                pv.p1 = new IntPtr(unchecked((long)val));
            }
            else
            {
                pv.p1 = new IntPtr(unchecked((int)(val & 0xFFFFFFFFUL)));
                pv.p2 = new IntPtr(unchecked((int)(val >> 32)));
            }
            return pv;
        }

        public static PROPVARIANT FromString(string s)
        {
            PROPVARIANT pv = new PROPVARIANT();
            pv.vt = VT_LPWSTR;
            pv.p1 = Marshal.StringToCoTaskMemUni(s ?? "");
            return pv;
        }

        public static PROPVARIANT FromGuid(Guid g)
        {
            PROPVARIANT pv = new PROPVARIANT();
            pv.vt = VT_CLSID;
            byte[] bytes = g.ToByteArray();
            IntPtr ptr = Marshal.AllocCoTaskMem(bytes.Length);
            Marshal.Copy(bytes, 0, ptr, bytes.Length);
            pv.p1 = ptr;
            return pv;
        }

        public static PROPVARIANT FromUnknown(object obj)
        {
            PROPVARIANT pv = new PROPVARIANT();
            pv.vt = VT_UNKNOWN;
            pv.p1 = Marshal.GetIUnknownForObject(obj);
            return pv;
        }

        public static PROPVARIANT FromBytes(byte[] data)
        {
            PROPVARIANT pv = new PROPVARIANT();
            pv.vt = (ushort)(VT_VECTOR | VT_UI1);
            int len = data != null ? data.Length : 0;
            pv.p1 = new IntPtr(len);
            IntPtr ptr = Marshal.AllocCoTaskMem(Math.Max(1, len));
            if (len > 0) Marshal.Copy(data, 0, ptr, len);
            pv.p2 = ptr;
            return pv;
        }

        public uint ToUInt32()
        {
            if (vt == VT_UI4 || vt == 10 || vt == 3) return unchecked((uint)p1.ToInt64());
            if (vt == VT_UI8) return unchecked((uint)ToUInt64());
            return 0;
        }

        public ulong ToUInt64()
        {
            if (vt == VT_UI4) return unchecked((uint)p1.ToInt64());
            if (vt == VT_UI8)
            {
                if (IntPtr.Size == 8) return unchecked((ulong)p1.ToInt64());
                ulong lo = unchecked((uint)p1.ToInt32());
                ulong hi = unchecked((uint)p2.ToInt32());
                return (hi << 32) | lo;
            }
            return 0;
        }

        public string ToStringValue()
        {
            if (vt == VT_LPWSTR && p1 != IntPtr.Zero)
            {
                return Marshal.PtrToStringUni(p1) ?? "";
            }
            return "";
        }

        public byte[] ToBytes()
        {
            if (vt == (ushort)(VT_VECTOR | VT_UI1))
            {
                int len = unchecked((int)(uint)p1.ToInt64());
                if (len <= 0 || p2 == IntPtr.Zero) return new byte[0];
                byte[] buf = new byte[len];
                Marshal.Copy(p2, buf, 0, len);
                return buf;
            }
            return new byte[0];
        }
    }

    [ComImport]
    [Guid("a1567595-4c2f-4574-a6fa-ecef917b9a40")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPortableDeviceManager
    {
        [PreserveSig]
        int GetDevices(IntPtr pPnPDeviceIDs, ref uint pcPnPDeviceIDs);
        [PreserveSig]
        int RefreshDeviceList();
        [PreserveSig]
        int GetDeviceFriendlyName([MarshalAs(UnmanagedType.LPWStr)] string pszPnPDeviceID, IntPtr pDeviceFriendlyName, ref uint pcchDeviceFriendlyName);
        [PreserveSig]
        int GetDeviceDescription([MarshalAs(UnmanagedType.LPWStr)] string pszPnPDeviceID, IntPtr pDeviceDescription, ref uint pcchDeviceDescription);
        [PreserveSig]
        int GetDeviceManufacturer([MarshalAs(UnmanagedType.LPWStr)] string pszPnPDeviceID, IntPtr pDeviceManufacturer, ref uint pcchDeviceManufacturer);
    }

    [ComImport]
    [Guid("625e2df8-6392-4cf0-9ad1-3cfa5f17775c")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPortableDevice
    {
        [PreserveSig]
        int Open([MarshalAs(UnmanagedType.LPWStr)] string pszPnPDeviceID, IPortableDeviceValues pClientInfo);
        [PreserveSig]
        int SendCommand(uint dwFlags, IPortableDeviceValues pParameters, out IPortableDeviceValues ppResults);
        [PreserveSig]
        int Content(out IntPtr ppContent);
        [PreserveSig]
        int Capabilities(out IntPtr ppCapabilities);
        [PreserveSig]
        int Cancel();
        [PreserveSig]
        int Close();
    }

    [ComImport]
    [Guid("6848f6f2-3155-4f86-b6f5-263eeeab3143")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPortableDeviceValues
    {
        [PreserveSig]
        int GetCount(out uint pcelt);
        [PreserveSig]
        int GetAt(uint index, ref PROPERTYKEY pKey, ref PROPVARIANT pValue);
        [PreserveSig]
        int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pValue);
        [PreserveSig]
        int GetValue(ref PROPERTYKEY key, out PROPVARIANT pValue);
    }

    [ComImport]
    [Guid("89b2e422-4f1b-4316-bcef-a44afea83eb3")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPortableDevicePropVariantCollection
    {
        [PreserveSig]
        int GetCount(out uint pcElems);
        [PreserveSig]
        int GetAt(uint dwIndex, out PROPVARIANT pValue);
        [PreserveSig]
        int Add(ref PROPVARIANT pValue);
    }

    public static class WpdKeys
    {
        public static readonly Guid CLSID_PortableDeviceManager = new Guid("0af10cec-2ecd-4b92-9581-34f6ae0637f3");
        public static readonly Guid CLSID_PortableDevice = new Guid("f7c0039a-4762-488a-b4b3-760ef9a1ba9b");
        public static readonly Guid CLSID_PortableDeviceValues = new Guid("0c15d503-d017-47ce-9016-7b3f978721cc");
        public static readonly Guid CLSID_PortableDevicePropVariantCollection = new Guid("08a99e2f-6d6d-4b80-af5a-baf2bcbe4cb9");

        private static readonly Guid GUID_CLIENT_INFO = new Guid("204d9f0c-2292-4080-9f42-40664e70f859");
        public static readonly PROPERTYKEY WPD_CLIENT_NAME = new PROPERTYKEY(GUID_CLIENT_INFO, 2);
        public static readonly PROPERTYKEY WPD_CLIENT_MAJOR_VERSION = new PROPERTYKEY(GUID_CLIENT_INFO, 3);
        public static readonly PROPERTYKEY WPD_CLIENT_MINOR_VERSION = new PROPERTYKEY(GUID_CLIENT_INFO, 4);
        public static readonly PROPERTYKEY WPD_CLIENT_REVISION = new PROPERTYKEY(GUID_CLIENT_INFO, 5);

        private static readonly Guid GUID_COMMON_CMD = new Guid("f0422a9c-5dc8-4440-b5bd-5df28835658a");
        public static readonly PROPERTYKEY WPD_PROPERTY_COMMON_COMMAND_CATEGORY = new PROPERTYKEY(GUID_COMMON_CMD, 1001);
        public static readonly PROPERTYKEY WPD_PROPERTY_COMMON_COMMAND_ID = new PROPERTYKEY(GUID_COMMON_CMD, 1002);
        public static readonly PROPERTYKEY WPD_PROPERTY_COMMON_HRESULT = new PROPERTYKEY(GUID_COMMON_CMD, 1003);

        public static readonly Guid WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS = new Guid("4d545058-1a2e-4106-a357-771e0819fc56");
        public const uint CMD_WITHOUT_DATA = 12;
        public const uint CMD_WITH_DATA_READ = 13;
        public const uint CMD_WITH_DATA_WRITE = 14;
        public const uint CMD_READ_DATA = 15;
        public const uint CMD_WRITE_DATA = 16;
        public const uint CMD_END_DATA_TRANSFER = 17;

        public static readonly PROPERTYKEY MTP_EXT_OPERATION_CODE = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1001);
        public static readonly PROPERTYKEY MTP_EXT_OPERATION_PARAMS = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1002);
        public static readonly PROPERTYKEY MTP_EXT_RESPONSE_CODE = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1003);
        public static readonly PROPERTYKEY MTP_EXT_TRANSFER_CONTEXT = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1006);
        public static readonly PROPERTYKEY MTP_EXT_TRANSFER_TOTAL_DATA_SIZE = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1007);
        public static readonly PROPERTYKEY MTP_EXT_NUM_BYTES_TO_READ = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1008);
        public static readonly PROPERTYKEY MTP_EXT_NUM_BYTES_READ = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1009);
        public static readonly PROPERTYKEY MTP_EXT_NUM_BYTES_TO_WRITE = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1010);
        public static readonly PROPERTYKEY MTP_EXT_NUM_BYTES_WRITTEN = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1011);
        public static readonly PROPERTYKEY MTP_EXT_TRANSFER_DATA = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1012);
        public static readonly PROPERTYKEY MTP_EXT_OPTIMAL_BUFFER_SIZE = new PROPERTYKEY(WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS, 1013);
    }

    public sealed class MtpResponse
    {
        public uint Code;
        public byte[] Data = new byte[0];
    }

    public sealed class EosEventItem
    {
        public uint Code;
        public bool IsHost;
        public uint Handle;
        public ushort Format;
        public uint Size;
    }

    public sealed class CachedPhoto
    {
        public string Id;
        public string Source;
        public byte[] JpegBytes;
    }

    public sealed class WpdCanonCamera
    {
        private readonly object _usbLock = new object();
        private IPortableDevice _device;
        private string _deviceId = "";
        private string _model = "";
        private string _label = "Canon USB";
        private bool _connected = false;
        private bool _isCanon = false;
        private volatile bool _mtpOk = false;
        private string _lastLog = "";
        private volatile bool _tetherRunning = false;
        private volatile bool _capturing = false;
        private int _liveClients = 0;

        public bool Connected { get { return _connected; } }
        public bool MtpOk { get { return _mtpOk; } }
        public string Model { get { return _model; } }
        public string Label { get { return _label; } }
        public bool TetherRunning { get { return _tetherRunning; } set { _tetherRunning = value; } }
        public bool Capturing { get { return _capturing; } }
        public bool LiveRunning { get { return _connected && _liveClients > 0; } }

        private void LogOnce(string msg)
        {
            if (msg != _lastLog)
            {
                _lastLog = msg;
                Console.WriteLine("[WPD] " + msg);
            }
        }

        private static string ShortLabel(string model)
        {
            string cleaned = Regex.Replace((model ?? "").Trim(), @"\s+", " ");
            cleaned = Regex.Replace(cleaned, @"^Canon\s+EOS\s+", "Canon ", RegexOptions.IgnoreCase);
            return string.IsNullOrEmpty(cleaned) ? "Canon USB" : cleaned;
        }

        private static IPortableDeviceValues CreateValues()
        {
            return (IPortableDeviceValues)Activator.CreateInstance(Type.GetTypeFromCLSID(WpdKeys.CLSID_PortableDeviceValues));
        }

        private static IPortableDevicePropVariantCollection CreateCollection(uint[] items)
        {
            IPortableDevicePropVariantCollection col = (IPortableDevicePropVariantCollection)Activator.CreateInstance(
                Type.GetTypeFromCLSID(WpdKeys.CLSID_PortableDevicePropVariantCollection)
            );
            if (items != null)
            {
                for (int i = 0; i < items.Length; i++)
                {
                    PROPVARIANT pv = PROPVARIANT.FromUInt32(items[i]);
                    try { col.Add(ref pv); }
                    finally { PROPVARIANT.PropVariantClear(ref pv); }
                }
            }
            return col;
        }

        private static void SetVal(IPortableDeviceValues vals, PROPERTYKEY key, PROPVARIANT pv)
        {
            try
            {
                PROPERTYKEY k = key;
                PROPVARIANT v = pv;
                vals.SetValue(ref k, ref v);
            }
            finally
            {
                PROPVARIANT.PropVariantClear(ref pv);
            }
        }

        private static uint GetUInt32(IPortableDeviceValues vals, PROPERTYKEY key, uint fallback)
        {
            if (vals == null) return fallback;
            PROPERTYKEY k = key;
            PROPVARIANT pv;
            int hr = vals.GetValue(ref k, out pv);
            if (hr < 0) return fallback;
            try { return pv.ToUInt32(); }
            finally { PROPVARIANT.PropVariantClear(ref pv); }
        }

        private static ulong GetUInt64(IPortableDeviceValues vals, PROPERTYKEY key, ulong fallback)
        {
            if (vals == null) return fallback;
            PROPERTYKEY k = key;
            PROPVARIANT pv;
            int hr = vals.GetValue(ref k, out pv);
            if (hr < 0) return fallback;
            try { return pv.ToUInt64(); }
            finally { PROPVARIANT.PropVariantClear(ref pv); }
        }

        private static string GetString(IPortableDeviceValues vals, PROPERTYKEY key)
        {
            if (vals == null) return "";
            PROPERTYKEY k = key;
            PROPVARIANT pv;
            int hr = vals.GetValue(ref k, out pv);
            if (hr < 0) return "";
            try { return pv.ToStringValue(); }
            finally { PROPVARIANT.PropVariantClear(ref pv); }
        }

        private static byte[] GetBytes(IPortableDeviceValues vals, PROPERTYKEY key)
        {
            if (vals == null) return new byte[0];
            PROPERTYKEY k = key;
            PROPVARIANT pv;
            int hr = vals.GetValue(ref k, out pv);
            if (hr < 0) return new byte[0];
            try { return pv.ToBytes(); }
            finally { PROPVARIANT.PropVariantClear(ref pv); }
        }

        private static string QueryDeviceString(IPortableDeviceManager mgr, string devId, int kind)
        {
            uint len = 0;
            int hr = kind == 0
                ? mgr.GetDeviceFriendlyName(devId, IntPtr.Zero, ref len)
                : (kind == 1
                    ? mgr.GetDeviceDescription(devId, IntPtr.Zero, ref len)
                    : mgr.GetDeviceManufacturer(devId, IntPtr.Zero, ref len));
            if (hr < 0 || len == 0) return "";
            IntPtr buf = Marshal.AllocHGlobal((int)(len * 2));
            try
            {
                hr = kind == 0
                    ? mgr.GetDeviceFriendlyName(devId, buf, ref len)
                    : (kind == 1
                        ? mgr.GetDeviceDescription(devId, buf, ref len)
                        : mgr.GetDeviceManufacturer(devId, buf, ref len));
                if (hr < 0) return "";
                return Marshal.PtrToStringUni(buf) ?? "";
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
        }

        private static string[] ListWpdDevices(out string bestName, out string bestMfg)
        {
            bestName = "";
            bestMfg = "";
            IPortableDeviceManager mgr = (IPortableDeviceManager)Activator.CreateInstance(
                Type.GetTypeFromCLSID(WpdKeys.CLSID_PortableDeviceManager)
            );
            try
            {
                mgr.RefreshDeviceList();
                uint count = 0;
                mgr.GetDevices(IntPtr.Zero, ref count);
                if (count == 0) return new string[0];

                IntPtr ptrArr = Marshal.AllocHGlobal((int)(count * IntPtr.Size));
                List<string> ids = new List<string>();
                try
                {
                    int hr = mgr.GetDevices(ptrArr, ref count);
                    if (hr < 0) return new string[0];
                    for (int i = 0; i < (int)count; i++)
                    {
                        IntPtr pStr = Marshal.ReadIntPtr(ptrArr, i * IntPtr.Size);
                        if (pStr != IntPtr.Zero)
                        {
                            try { ids.Add(Marshal.PtrToStringUni(pStr) ?? ""); }
                            finally { Marshal.FreeCoTaskMem(pStr); }
                        }
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(ptrArr);
                }

                List<string> sorted = new List<string>();
                for (int i = 0; i < ids.Count; i++)
                {
                    string id = ids[i];
                    string fn = QueryDeviceString(mgr, id, 0);
                    string desc = QueryDeviceString(mgr, id, 1);
                    string mfg = QueryDeviceString(mgr, id, 2);
                    string hay = (id + " " + fn + " " + desc + " " + mfg).ToLowerInvariant();
                    if (hay.Contains("canon") || hay.Contains("eos") || hay.Contains("vid_04a9"))
                    {
                        sorted.Insert(0, id);
                        if (string.IsNullOrEmpty(bestName)) bestName = !string.IsNullOrEmpty(fn) ? fn : desc;
                        if (string.IsNullOrEmpty(bestMfg)) bestMfg = mfg;
                    }
                    else
                    {
                        sorted.Add(id);
                    }
                }
                if (string.IsNullOrEmpty(bestName) && sorted.Count > 0)
                {
                    bestName = QueryDeviceString(mgr, sorted[0], 0);
                    bestMfg = QueryDeviceString(mgr, sorted[0], 2);
                }
                return sorted.ToArray();
            }
            finally
            {
                Marshal.ReleaseComObject(mgr);
            }
        }

        private MtpResponse ExecuteNoDataRaw(uint opcode, uint[] opParams)
        {
            IPortableDeviceValues req = CreateValues();
            IPortableDevicePropVariantCollection col = CreateCollection(opParams);
            IPortableDeviceValues res = null;
            try
            {
                SetVal(req, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_CATEGORY, PROPVARIANT.FromGuid(WpdKeys.WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS));
                SetVal(req, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_ID, PROPVARIANT.FromUInt32(WpdKeys.CMD_WITHOUT_DATA));
                SetVal(req, WpdKeys.MTP_EXT_OPERATION_CODE, PROPVARIANT.FromUInt32(opcode));
                SetVal(req, WpdKeys.MTP_EXT_OPERATION_PARAMS, PROPVARIANT.FromUnknown(col));

                int hr = _device.SendCommand(0, req, out res);
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                int cmdHr = unchecked((int)GetUInt32(res, WpdKeys.WPD_PROPERTY_COMMON_HRESULT, 0));
                if (cmdHr < 0) Marshal.ThrowExceptionForHR(cmdHr);
                uint rc = GetUInt32(res, WpdKeys.MTP_EXT_RESPONSE_CODE, 0x2001);
                return new MtpResponse { Code = rc };
            }
            finally
            {
                if (res != null) Marshal.ReleaseComObject(res);
                Marshal.ReleaseComObject(col);
                Marshal.ReleaseComObject(req);
            }
        }

        private MtpResponse ExecuteReadRaw(uint opcode, uint[] opParams)
        {
            IPortableDeviceValues req = CreateValues();
            IPortableDevicePropVariantCollection col = CreateCollection(opParams);
            IPortableDeviceValues res = null;
            string ctx = "";
            try
            {
                SetVal(req, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_CATEGORY, PROPVARIANT.FromGuid(WpdKeys.WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS));
                SetVal(req, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_ID, PROPVARIANT.FromUInt32(WpdKeys.CMD_WITH_DATA_READ));
                SetVal(req, WpdKeys.MTP_EXT_OPERATION_CODE, PROPVARIANT.FromUInt32(opcode));
                SetVal(req, WpdKeys.MTP_EXT_OPERATION_PARAMS, PROPVARIANT.FromUnknown(col));

                int hr = _device.SendCommand(0, req, out res);
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                int cmdHr = unchecked((int)GetUInt32(res, WpdKeys.WPD_PROPERTY_COMMON_HRESULT, 0));
                if (cmdHr < 0) Marshal.ThrowExceptionForHR(cmdHr);

                ctx = GetString(res, WpdKeys.MTP_EXT_TRANSFER_CONTEXT);
                if (string.IsNullOrEmpty(ctx))
                {
                    uint rcOnly = GetUInt32(res, WpdKeys.MTP_EXT_RESPONSE_CODE, 0x2002);
                    return new MtpResponse { Code = rcOnly };
                }

                ulong totalSize = GetUInt64(res, WpdKeys.MTP_EXT_TRANSFER_TOTAL_DATA_SIZE, 0);
                uint optSize = GetUInt32(res, WpdKeys.MTP_EXT_OPTIMAL_BUFFER_SIZE, 262144);
                if (optSize == 0) optSize = 262144;

                MemoryStream ms = new MemoryStream();
                ulong received = 0;
                while (totalSize == 0 || received < totalSize)
                {
                    uint toRead = totalSize > 0
                        ? (uint)Math.Min((ulong)optSize, totalSize - received)
                        : optSize;
                    if (toRead == 0) break;

                    IPortableDeviceValues readReq = CreateValues();
                    IPortableDeviceValues readRes = null;
                    try
                    {
                        SetVal(readReq, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_CATEGORY, PROPVARIANT.FromGuid(WpdKeys.WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS));
                        SetVal(readReq, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_ID, PROPVARIANT.FromUInt32(WpdKeys.CMD_READ_DATA));
                        SetVal(readReq, WpdKeys.MTP_EXT_TRANSFER_CONTEXT, PROPVARIANT.FromString(ctx));
                        SetVal(readReq, WpdKeys.MTP_EXT_NUM_BYTES_TO_READ, PROPVARIANT.FromUInt32(toRead));
                        SetVal(readReq, WpdKeys.MTP_EXT_TRANSFER_DATA, PROPVARIANT.FromBytes(new byte[toRead]));

                        hr = _device.SendCommand(0, readReq, out readRes);
                        if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                        cmdHr = unchecked((int)GetUInt32(readRes, WpdKeys.WPD_PROPERTY_COMMON_HRESULT, 0));
                        if (cmdHr < 0) Marshal.ThrowExceptionForHR(cmdHr);

                        byte[] chunk = GetBytes(readRes, WpdKeys.MTP_EXT_TRANSFER_DATA);
                        uint actual = GetUInt32(readRes, WpdKeys.MTP_EXT_NUM_BYTES_READ, (uint)chunk.Length);
                        int take = (int)Math.Min(actual, (uint)chunk.Length);
                        if (take > 0)
                        {
                            ms.Write(chunk, 0, take);
                            received += (ulong)take;
                        }
                        if (take == 0 || (totalSize == 0 && take < (int)toRead)) break;
                    }
                    finally
                    {
                        if (readRes != null) Marshal.ReleaseComObject(readRes);
                        Marshal.ReleaseComObject(readReq);
                    }
                }

                uint endCode = EndTransferRaw(ctx);
                ctx = "";
                return new MtpResponse { Code = endCode, Data = ms.ToArray() };
            }
            finally
            {
                if (!string.IsNullOrEmpty(ctx))
                {
                    try { EndTransferRaw(ctx); } catch { }
                }
                if (res != null) Marshal.ReleaseComObject(res);
                Marshal.ReleaseComObject(col);
                Marshal.ReleaseComObject(req);
            }
        }

        private MtpResponse ExecuteWriteRaw(uint opcode, uint[] opParams, byte[] payload)
        {
            byte[] data = payload ?? new byte[0];
            IPortableDeviceValues req = CreateValues();
            IPortableDevicePropVariantCollection col = CreateCollection(opParams);
            IPortableDeviceValues res = null;
            string ctx = "";
            try
            {
                SetVal(req, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_CATEGORY, PROPVARIANT.FromGuid(WpdKeys.WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS));
                SetVal(req, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_ID, PROPVARIANT.FromUInt32(WpdKeys.CMD_WITH_DATA_WRITE));
                SetVal(req, WpdKeys.MTP_EXT_OPERATION_CODE, PROPVARIANT.FromUInt32(opcode));
                SetVal(req, WpdKeys.MTP_EXT_OPERATION_PARAMS, PROPVARIANT.FromUnknown(col));
                SetVal(req, WpdKeys.MTP_EXT_TRANSFER_TOTAL_DATA_SIZE, PROPVARIANT.FromUInt64((ulong)data.Length));

                int hr = _device.SendCommand(0, req, out res);
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                int cmdHr = unchecked((int)GetUInt32(res, WpdKeys.WPD_PROPERTY_COMMON_HRESULT, 0));
                if (cmdHr < 0) Marshal.ThrowExceptionForHR(cmdHr);

                ctx = GetString(res, WpdKeys.MTP_EXT_TRANSFER_CONTEXT);
                if (string.IsNullOrEmpty(ctx))
                {
                    return new MtpResponse { Code = GetUInt32(res, WpdKeys.MTP_EXT_RESPONSE_CODE, 0x2002) };
                }

                uint optSize = GetUInt32(res, WpdKeys.MTP_EXT_OPTIMAL_BUFFER_SIZE, 65536);
                if (optSize == 0) optSize = 65536;

                int offset = 0;
                while (offset < data.Length)
                {
                    int len = (int)Math.Min((int)optSize, data.Length - offset);
                    byte[] chunk = new byte[len];
                    Buffer.BlockCopy(data, offset, chunk, 0, len);

                    IPortableDeviceValues writeReq = CreateValues();
                    IPortableDeviceValues writeRes = null;
                    try
                    {
                        SetVal(writeReq, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_CATEGORY, PROPVARIANT.FromGuid(WpdKeys.WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS));
                        SetVal(writeReq, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_ID, PROPVARIANT.FromUInt32(WpdKeys.CMD_WRITE_DATA));
                        SetVal(writeReq, WpdKeys.MTP_EXT_TRANSFER_CONTEXT, PROPVARIANT.FromString(ctx));
                        SetVal(writeReq, WpdKeys.MTP_EXT_NUM_BYTES_TO_WRITE, PROPVARIANT.FromUInt32((uint)len));
                        SetVal(writeReq, WpdKeys.MTP_EXT_TRANSFER_DATA, PROPVARIANT.FromBytes(chunk));

                        hr = _device.SendCommand(0, writeReq, out writeRes);
                        if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                        cmdHr = unchecked((int)GetUInt32(writeRes, WpdKeys.WPD_PROPERTY_COMMON_HRESULT, 0));
                        if (cmdHr < 0) Marshal.ThrowExceptionForHR(cmdHr);

                        uint written = GetUInt32(writeRes, WpdKeys.MTP_EXT_NUM_BYTES_WRITTEN, (uint)len);
                        offset += written > 0 ? (int)written : len;
                    }
                    finally
                    {
                        if (writeRes != null) Marshal.ReleaseComObject(writeRes);
                        Marshal.ReleaseComObject(writeReq);
                    }
                }

                uint endCode = EndTransferRaw(ctx);
                ctx = "";
                return new MtpResponse { Code = endCode };
            }
            finally
            {
                if (!string.IsNullOrEmpty(ctx))
                {
                    try { EndTransferRaw(ctx); } catch { }
                }
                if (res != null) Marshal.ReleaseComObject(res);
                Marshal.ReleaseComObject(col);
                Marshal.ReleaseComObject(req);
            }
        }

        private uint EndTransferRaw(string ctx)
        {
            IPortableDeviceValues endReq = CreateValues();
            IPortableDeviceValues endRes = null;
            try
            {
                SetVal(endReq, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_CATEGORY, PROPVARIANT.FromGuid(WpdKeys.WPD_CATEGORY_MTP_EXT_VENDOR_OPERATIONS));
                SetVal(endReq, WpdKeys.WPD_PROPERTY_COMMON_COMMAND_ID, PROPVARIANT.FromUInt32(WpdKeys.CMD_END_DATA_TRANSFER));
                SetVal(endReq, WpdKeys.MTP_EXT_TRANSFER_CONTEXT, PROPVARIANT.FromString(ctx));
                int hr = _device.SendCommand(0, endReq, out endRes);
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                return GetUInt32(endRes, WpdKeys.MTP_EXT_RESPONSE_CODE, 0x2001);
            }
            finally
            {
                if (endRes != null) Marshal.ReleaseComObject(endRes);
                Marshal.ReleaseComObject(endReq);
            }
        }

        private uint SetEosPropRaw(uint propCode, uint value)
        {
            byte[] payload = new byte[12];
            Buffer.BlockCopy(BitConverter.GetBytes((uint)12), 0, payload, 0, 4);
            Buffer.BlockCopy(BitConverter.GetBytes(propCode), 0, payload, 4, 4);
            Buffer.BlockCopy(BitConverter.GetBytes(value), 0, payload, 8, 4);
            return ExecuteWriteRaw(0x9110, new uint[0], payload).Code;
        }

        private static bool IsJpeg(byte[] b)
        {
            return b != null && b.Length >= 4 && b[0] == 0xFF && b[1] == 0xD8;
        }

        private static List<EosEventItem> ParseEosEvents(byte[] buf)
        {
            List<EosEventItem> list = new List<EosEventItem>();
            if (buf == null || buf.Length < 8) return list;
            int pos = 0;
            while (pos + 8 <= buf.Length)
            {
                uint sz = BitConverter.ToUInt32(buf, pos);
                uint code = BitConverter.ToUInt32(buf, pos + 4);
                if (sz < 8 || pos + (int)sz > buf.Length) break;
                if ((code == 0xC181 || code == 0xC1A7) && sz >= 12)
                {
                    list.Add(new EosEventItem
                    {
                        Code = code,
                        IsHost = false,
                        Handle = BitConverter.ToUInt32(buf, pos + 8),
                        Format = sz >= 18 ? BitConverter.ToUInt16(buf, pos + 16) : (ushort)0,
                        Size = sz >= 32 ? BitConverter.ToUInt32(buf, pos + 28) : 0,
                    });
                }
                else if ((code == 0xC186 || code == 0xC1A9) && sz >= 12)
                {
                    list.Add(new EosEventItem
                    {
                        Code = code,
                        IsHost = true,
                        Handle = BitConverter.ToUInt32(buf, pos + 8),
                        Format = sz >= 14 ? BitConverter.ToUInt16(buf, pos + 12) : (ushort)0,
                        Size = sz >= 24 ? BitConverter.ToUInt32(buf, pos + 20) : 0,
                    });
                }
                pos += (int)sz;
            }
            return list;
        }

        private byte[] DownloadEventPhotoRaw(EosEventItem ev)
        {
            if (ev == null || ev.Handle == 0) return null;
            if (ev.IsHost)
            {
                if (ev.Format != 0 && ev.Format != 0x3801 && ev.Format != 0x3808)
                {
                    try { ExecuteNoDataRaw(0x9118, new uint[] { ev.Handle }); } catch { }
                    return null;
                }
                MemoryStream ms = new MemoryStream();
                uint offset = 0;
                uint total = ev.Size;
                uint chunkSize = 0x100000;
                while (true)
                {
                    uint toRead = total > 0 ? Math.Min(chunkSize, total - offset) : chunkSize;
                    if (total > 0 && toRead == 0) break;
                    MtpResponse r = ExecuteReadRaw(0x9107, new uint[] { ev.Handle, offset, toRead });
                    if (r.Code != 0x2001 || r.Data == null || r.Data.Length == 0) break;
                    ms.Write(r.Data, 0, r.Data.Length);
                    offset += (uint)r.Data.Length;
                    if (total > 0 && offset >= total) break;
                    if (r.Data.Length < (int)toRead) break;
                }
                try { ExecuteNoDataRaw(0x9117, new uint[] { ev.Handle }); } catch { }
                byte[] jpeg = ms.ToArray();
                return IsJpeg(jpeg) ? jpeg : null;
            }

            try
            {
                MtpResponse oi = ExecuteReadRaw(0x1008, new uint[] { ev.Handle });
                if (oi.Code == 0x2001 && oi.Data != null && oi.Data.Length >= 6)
                {
                    ushort fmt = BitConverter.ToUInt16(oi.Data, 4);
                    if (fmt != 0 && fmt != 0x3801 && fmt != 0x3808) return null;
                }
                else if (ev.Format != 0 && ev.Format != 0x3801 && ev.Format != 0x3808)
                {
                    return null;
                }
            }
            catch { }

            MtpResponse obj = ExecuteReadRaw(0x1009, new uint[] { ev.Handle });
            return obj.Code == 0x2001 && IsJpeg(obj.Data) ? obj.Data : null;
        }

        private List<byte[]> PollEventsRaw()
        {
            List<byte[]> photos = new List<byte[]>();
            MtpResponse evRes = ExecuteReadRaw(0x9116, new uint[0]);
            if (evRes.Code != 0x2001 || evRes.Data == null || evRes.Data.Length == 0) return photos;
            List<EosEventItem> items = ParseEosEvents(evRes.Data);
            for (int i = 0; i < items.Count; i++)
            {
                byte[] img = DownloadEventPhotoRaw(items[i]);
                if (img != null) photos.Add(img);
            }
            return photos;
        }

        private void CloseRaw()
        {
            if (_device != null)
            {
                try { if (_isCanon) SetEosPropRaw(0xD1B0, 0x00); } catch { }
                try { _device.Close(); } catch { }
                try { Marshal.ReleaseComObject(_device); } catch { }
                _device = null;
            }
            _connected = false;
            _deviceId = "";
            _isCanon = false;
            _mtpOk = false;
        }

        public bool EnsureConnected()
        {
            lock (_usbLock)
            {
                string bestName;
                string bestMfg;
                string[] ids = ListWpdDevices(out bestName, out bestMfg);
                if (ids.Length == 0)
                {
                    CloseRaw();
                    return false;
                }

                if (_connected && _device != null)
                {
                    bool stillPresent = false;
                    for (int i = 0; i < ids.Length; i++)
                    {
                        if (string.Equals(ids[i], _deviceId, StringComparison.OrdinalIgnoreCase))
                        {
                            stillPresent = true;
                            break;
                        }
                    }
                    if (stillPresent) return true;
                    CloseRaw();
                }

                for (int i = 0; i < ids.Length; i++)
                {
                    string candidate = ids[i];
                    IPortableDevice dev = (IPortableDevice)Activator.CreateInstance(
                        Type.GetTypeFromCLSID(WpdKeys.CLSID_PortableDevice)
                    );
                    IPortableDeviceValues client = CreateValues();
                    try
                    {
                        SetVal(client, WpdKeys.WPD_CLIENT_NAME, PROPVARIANT.FromString("IISPP GradBooth"));
                        SetVal(client, WpdKeys.WPD_CLIENT_MAJOR_VERSION, PROPVARIANT.FromUInt32(2));
                        SetVal(client, WpdKeys.WPD_CLIENT_MINOR_VERSION, PROPVARIANT.FromUInt32(0));
                        SetVal(client, WpdKeys.WPD_CLIENT_REVISION, PROPVARIANT.FromUInt32(0));

                        int hr = dev.Open(candidate, client);
                        if (hr < 0)
                        {
                            LogOnce("Open failed for " + candidate + " HR=0x" + hr.ToString("X8"));
                            Marshal.ReleaseComObject(dev);
                            continue;
                        }

                        _device = dev;
                        _deviceId = candidate;
                        _model = !string.IsNullOrEmpty(bestName) ? bestName : "Canon EOS";
                        _label = ShortLabel(_model);
                        _isCanon = true;
                        _mtpOk = false;

                        try
                        {
                            MtpResponse rm = ExecuteNoDataRaw(0x9114, new uint[] { 1 });
                            _isCanon = (rm.Code == 0x2001 || candidate.ToLowerInvariant().Contains("04a9") || _model.ToLowerInvariant().Contains("canon"));
                            if (rm.Code == 0x2001)
                            {
                                _mtpOk = true;
                                LogOnce("Canon MTP remote mode active on " + _label);
                                ExecuteNoDataRaw(0x9115, new uint[] { 1 });
                                uint[] dests = new uint[] { 0x06, 0x04, 0x02 };
                                for (int d = 0; d < dests.Length; d++)
                                {
                                    if (SetEosPropRaw(0xD11C, dests[d]) == 0x2001) break;
                                }
                                ExecuteReadRaw(0x9116, new uint[0]);
                                ExecuteReadRaw(0x9116, new uint[0]);
                            }
                            else
                            {
                                LogOnce("Canon MTP 0x9114 returned 0x" + rm.Code.ToString("X4") + "; using DCIM shutter fallback.");
                            }
                        }
                        catch (Exception ex)
                        {
                            LogOnce("Canon MTP init failed (" + ex.Message + "); using DCIM shutter fallback.");
                        }

                        _connected = true;
                        return true;
                    }
                    catch (Exception ex)
                    {
                        LogOnce("Device connect error: " + ex.Message);
                        try { Marshal.ReleaseComObject(dev); } catch { }
                    }
                    finally
                    {
                        Marshal.ReleaseComObject(client);
                    }
                }
                return false;
            }
        }

        public bool BeginLiveView()
        {
            lock (_usbLock)
            {
                if (!_connected && !EnsureConnected()) return false;
                _liveClients++;
                if (_liveClients == 1 && _isCanon && _mtpOk)
                {
                    try
                    {
                        SetEosPropRaw(0xD1B3, 1);
                        if (SetEosPropRaw(0xD1B0, 0x03) != 0x2001)
                        {
                            SetEosPropRaw(0xD1B0, 0x02);
                        }
                    }
                    catch (Exception ex)
                    {
                        LogOnce("Live view enable failed: " + ex.Message);
                    }
                }
                return true;
            }
        }

        public void EndLiveView()
        {
            lock (_usbLock)
            {
                if (_liveClients > 0) _liveClients--;
                if (_liveClients == 0 && _connected && _isCanon && _mtpOk)
                {
                    try { SetEosPropRaw(0xD1B0, 0x00); } catch { }
                }
            }
        }

        public byte[] GetLiveViewFrame()
        {
            if (_capturing || !_mtpOk) return null;
            lock (_usbLock)
            {
                if (!_connected || _capturing || !_mtpOk) return null;
                try
                {
                    MtpResponse r = ExecuteReadRaw(0x9153, new uint[] { 0x00100000 });
                    if (r.Code != 0x2001)
                    {
                        LogOnce("Live view 0x9153 returned 0x" + r.Code.ToString("X4"));
                        return null;
                    }
                    return IsJpeg(r.Data) ? r.Data : null;
                }
                catch (Exception ex)
                {
                    LogOnce("Live view error: " + ex.Message);
                    return null;
                }
            }
        }

        public List<byte[]> PollShutterPhotos()
        {
            if (!_connected || _capturing || !_mtpOk) return new List<byte[]>();
            lock (_usbLock)
            {
                if (!_connected || _capturing || !_mtpOk) return new List<byte[]>();
                try
                {
                    return PollEventsRaw();
                }
                catch (Exception ex)
                {
                    LogOnce("Event poll 0x9116 failed: " + ex.Message);
                    return new List<byte[]>();
                }
            }
        }

        public byte[] CapturePhoto()
        {
            _capturing = true;
            try
            {
                lock (_usbLock)
                {
                    if (!_connected && !EnsureConnected())
                    {
                        throw new InvalidOperationException("No Canon camera detected over Windows USB.");
                    }

                    try { ExecuteReadRaw(0x9116, new uint[0]); } catch { }

                    bool fired = false;
                    for (int attempt = 0; attempt < 3; attempt++)
                    {
                        MtpResponse half = null;
                        MtpResponse full = null;
                        try { half = ExecuteNoDataRaw(0x9128, new uint[] { 1, 0 }); } catch { }
                        Thread.Sleep(180);
                        try { full = ExecuteNoDataRaw(0x9128, new uint[] { 2, 0 }); } catch { }
                        Thread.Sleep(150);
                        try { ExecuteNoDataRaw(0x9129, new uint[] { 2 }); } catch { }
                        try { ExecuteNoDataRaw(0x9129, new uint[] { 1 }); } catch { }

                        if (full != null && full.Code == 0x2001)
                        {
                            fired = true;
                            break;
                        }
                        if ((half != null && (half.Code == 0x2019 || half.Code == 0xA102)) ||
                            (full != null && (full.Code == 0x2019 || full.Code == 0xA102)))
                        {
                            Thread.Sleep(300);
                            continue;
                        }
                        break;
                    }

                    if (!fired)
                    {
                        try
                        {
                            MtpResponse rel = ExecuteNoDataRaw(0x910F, new uint[0]);
                            if (rel.Code == 0x2001) fired = true;
                        }
                        catch { }
                    }
                    if (!fired)
                    {
                        try
                        {
                            MtpResponse init = ExecuteNoDataRaw(0x100E, new uint[] { 0, 0 });
                            if (init.Code == 0x2001) fired = true;
                        }
                        catch { }
                    }
                    if (!fired)
                    {
                        throw new InvalidOperationException("Camera refused shutter command (check lens focus or SD card).");
                    }

                    DateTime deadline = DateTime.UtcNow.AddSeconds(12);
                    while (DateTime.UtcNow < deadline)
                    {
                        List<byte[]> got = PollEventsRaw();
                        if (got.Count > 0) return got[0];
                        Thread.Sleep(120);
                    }
                    throw new TimeoutException("Timed out waiting for JPEG from Canon camera.");
                }
            }
            finally
            {
                _capturing = false;
            }
        }

        public void Close()
        {
            lock (_usbLock)
            {
                CloseRaw();
            }
        }
    }

    public sealed class GradBoothWpdServer
    {
        private readonly WpdCanonCamera _camera = new WpdCanonCamera();
        private readonly object _cacheLock = new object();
        private readonly Dictionary<string, CachedPhoto> _photos = new Dictionary<string, CachedPhoto>();
        private readonly Queue<string> _photoOrder = new Queue<string>();
        private readonly object _sseLock = new object();
        private readonly List<Queue<string>> _sseClients = new List<Queue<string>>();
        private readonly HashSet<string> _shellSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private bool _shellSeeded = false;
        private readonly TcpListener _listener;
        private volatile bool _stopping = false;
        private int _seq = 0;
        private Thread _watcherThread;

        public GradBoothWpdServer(int port)
        {
            _listener = new TcpListener(IPAddress.Loopback, port);
        }

        public void Start()
        {
            _listener.Start();
            try
            {
                _camera.EnsureConnected();
            }
            catch (Exception ex)
            {
                Console.WriteLine("Camera scan warning: " + ex.Message);
            }
            _watcherThread = new Thread(WatcherLoop) { IsBackground = true };
            _watcherThread.Start();

            Console.WriteLine("GradBooth Windows Camera Bridge listening on http://127.0.0.1:8000");
            if (_camera.Connected)
            {
                Console.WriteLine("Camera detected: " + _camera.Label);
            }
            else
            {
                Console.WriteLine("Waiting for Canon camera over USB (keep camera turned on)...");
            }
            Console.WriteLine("Return to Microsoft Edge - GradBooth connects automatically.");
            Console.WriteLine("Press Ctrl+C to stop.");

            while (!_stopping)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClient, client);
                }
                catch
                {
                    if (_stopping) break;
                }
            }
        }

        public void Stop()
        {
            _stopping = true;
            try { _listener.Stop(); } catch { }
            _camera.Close();
        }

        private void WatcherLoop()
        {
            int tick = 0;
            while (!_stopping)
            {
                try
                {
                    tick++;
                    if (!_camera.Connected && tick % 6 == 0)
                    {
                        _camera.EnsureConnected();
                    }
                    if (_camera.Connected && !_camera.Capturing)
                    {
                        if (_camera.MtpOk)
                        {
                            List<byte[]> shots = _camera.PollShutterPhotos();
                            for (int i = 0; i < shots.Count; i++)
                            {
                                CachedPhoto saved = StorePhoto(shots[i], _camera.TetherRunning ? _camera.Label + " (Tether)" : _camera.Label);
                                BroadcastSse(saved);
                            }
                        }
                        else if (tick % 4 == 0)
                        {
                            ScanShellDcimFallback();
                        }
                    }
                }
                catch { }
                Thread.Sleep(350);
            }
        }

        // ponytail: Shell.Application fallback copies via temp dir; replace with IPortableDeviceContent stream if high burst rate needed
        private void ScanShellDcimFallback()
        {
            Thread sta = new Thread(delegate()
            {
                try
                {
                    Type shellType = Type.GetTypeFromProgID("Shell.Application");
                    if (shellType == null) return;
                    object shell = Activator.CreateInstance(shellType);
                    try
                    {
                        object ns17 = shellType.InvokeMember("NameSpace", BindingFlags.InvokeMethod, null, shell, new object[] { 17 });
                        if (ns17 == null) return;
                        object rootItems = ns17.GetType().InvokeMember("Items", BindingFlags.InvokeMethod, null, ns17, null);
                        if (rootItems == null) return;

                        object camFolder = null;
                        foreach (object item in (IEnumerable)rootItems)
                        {
                            string nm = Convert.ToString(item.GetType().InvokeMember("Name", BindingFlags.GetProperty, null, item, null)) ?? "";
                            string pth = Convert.ToString(item.GetType().InvokeMember("Path", BindingFlags.GetProperty, null, item, null)) ?? "";
                            string low = (nm + " " + pth).ToLowerInvariant();
                            if (low.Contains("canon") || low.Contains("eos"))
                            {
                                camFolder = item.GetType().InvokeMember("GetFolder", BindingFlags.GetProperty, null, item, null);
                                break;
                            }
                        }
                        if (camFolder == null) return;

                        object dcimFolder = FindSubFolder(camFolder, "DCIM", 2);
                        if (dcimFolder == null) return;

                        List<object[]> jpegItems = new List<object[]>();
                        CollectShellJpegs(dcimFolder, "", jpegItems);

                        if (!_shellSeeded)
                        {
                            for (int i = 0; i < jpegItems.Count; i++)
                            {
                                _shellSeen.Add((string)jpegItems[i][0]);
                            }
                            _shellSeeded = true;
                            return;
                        }

                        string tempDir = Path.Combine(Path.GetTempPath(), "gradbooth_wpd_in");
                        Directory.CreateDirectory(tempDir);
                        object tempNs = shellType.InvokeMember("NameSpace", BindingFlags.InvokeMethod, null, shell, new object[] { tempDir });
                        if (tempNs == null) return;

                        for (int i = 0; i < jpegItems.Count; i++)
                        {
                            string key = (string)jpegItems[i][0];
                            string fileName = (string)jpegItems[i][1];
                            object fileItem = jpegItems[i][2];
                            if (_shellSeen.Contains(key)) continue;

                            string localPath = Path.Combine(tempDir, fileName);
                            try { if (File.Exists(localPath)) File.Delete(localPath); } catch { }
                            tempNs.GetType().InvokeMember("CopyHere", BindingFlags.InvokeMethod, null, tempNs, new object[] { fileItem, 4 | 16 | 1024 });

                            byte[] imgBytes = null;
                            long prevLen = -1;
                            for (int w = 0; w < 20; w++)
                            {
                                Thread.Sleep(200);
                                if (!File.Exists(localPath)) continue;
                                long len = new FileInfo(localPath).Length;
                                if (len > 0 && len == prevLen)
                                {
                                    imgBytes = File.ReadAllBytes(localPath);
                                    break;
                                }
                                prevLen = len;
                            }
                            try { if (File.Exists(localPath)) File.Delete(localPath); } catch { }
                            _shellSeen.Add(key);
                            if (imgBytes != null && imgBytes.Length >= 4 && imgBytes[0] == 0xFF && imgBytes[1] == 0xD8)
                            {
                                CachedPhoto saved = StorePhoto(imgBytes, _camera.Label);
                                BroadcastSse(saved);
                            }
                        }
                    }
                    finally
                    {
                        try { Marshal.ReleaseComObject(shell); } catch { }
                    }
                }
                catch { }
            });
            sta.SetApartmentState(ApartmentState.STA);
            sta.IsBackground = true;
            sta.Start();
            sta.Join(8000);
        }

        private static object FindSubFolder(object folder, string targetName, int depth)
        {
            if (folder == null || depth < 0) return null;
            object items = folder.GetType().InvokeMember("Items", BindingFlags.InvokeMethod, null, folder, null);
            if (items == null) return null;
            foreach (object item in (IEnumerable)items)
            {
                bool isFolder = Convert.ToBoolean(item.GetType().InvokeMember("IsFolder", BindingFlags.GetProperty, null, item, null));
                if (!isFolder) continue;
                string nm = Convert.ToString(item.GetType().InvokeMember("Name", BindingFlags.GetProperty, null, item, null)) ?? "";
                object sub = item.GetType().InvokeMember("GetFolder", BindingFlags.GetProperty, null, item, null);
                if (string.Equals(nm, targetName, StringComparison.OrdinalIgnoreCase)) return sub;
                object deeper = FindSubFolder(sub, targetName, depth - 1);
                if (deeper != null) return deeper;
            }
            return null;
        }

        private static void CollectShellJpegs(object folder, string prefix, List<object[]> output)
        {
            if (folder == null) return;
            object items = folder.GetType().InvokeMember("Items", BindingFlags.InvokeMethod, null, folder, null);
            if (items == null) return;
            foreach (object item in (IEnumerable)items)
            {
                bool isFolder = Convert.ToBoolean(item.GetType().InvokeMember("IsFolder", BindingFlags.GetProperty, null, item, null));
                string nm = Convert.ToString(item.GetType().InvokeMember("Name", BindingFlags.GetProperty, null, item, null)) ?? "";
                string rel = string.IsNullOrEmpty(prefix) ? nm : (prefix + "/" + nm);
                if (isFolder)
                {
                    object sub = item.GetType().InvokeMember("GetFolder", BindingFlags.GetProperty, null, item, null);
                    CollectShellJpegs(sub, rel, output);
                }
                else if (nm.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) || nm.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase))
                {
                    output.Add(new object[] { rel, nm, item });
                }
            }
        }

        private CachedPhoto StorePhoto(byte[] jpeg, string source)
        {
            int n = Interlocked.Increment(ref _seq);
            string id = "WIN-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + "-" + n.ToString("D3");
            CachedPhoto item = new CachedPhoto { Id = id, Source = source ?? "Canon USB", JpegBytes = jpeg };
            lock (_cacheLock)
            {
                _photos[id] = item;
                _photoOrder.Enqueue(id);
                while (_photoOrder.Count > 24)
                {
                    string old = _photoOrder.Dequeue();
                    _photos.Remove(old);
                }
            }
            return item;
        }

        private CachedPhoto GetPhoto(string id)
        {
            lock (_cacheLock)
            {
                CachedPhoto item;
                return _photos.TryGetValue(id, out item) ? item : null;
            }
        }

        private void BroadcastSse(CachedPhoto photo)
        {
            string payload = "data: {\"type\":\"photo_added\",\"photo\":{\"id\":\"" + JsonEsc(photo.Id) +
                             "\",\"original_url\":\"/media/originals/" + JsonEsc(photo.Id) +
                             ".jpg\",\"source\":\"" + JsonEsc(photo.Source) + "\"}}\n\n";
            lock (_sseLock)
            {
                for (int i = 0; i < _sseClients.Count; i++)
                {
                    _sseClients[i].Enqueue(payload);
                }
            }
        }

        private static string JsonEsc(string s)
        {
            return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"");
        }

        private string BuildCameraJson()
        {
            bool connected = _camera.Connected;
            string camsJson = connected
                ? "[{\"model\":\"" + JsonEsc(_camera.Model) + "\",\"port\":\"wpd\",\"label\":\"" + JsonEsc(_camera.Label) +
                  "\",\"transport\":\"bridge\",\"tethered\":" + (_camera.TetherRunning ? "true" : "false") + "}]"
                : "[]";
            string tetherPorts = (_camera.TetherRunning && connected) ? "[\"wpd\"]" : "[]";
            string hint = connected
                ? _camera.Label + " ready via Windows WPD bridge. Press camera shutter or Take photo."
                : "Connect Canon M50 or 77D via USB and power it on.";
            return "{\"gphoto2_installed\":true,\"connected\":" + (connected ? "true" : "false") +
                   ",\"cameras\":" + camsJson +
                   ",\"tether_running\":" + (_camera.TetherRunning ? "true" : "false") +
                   ",\"tether_ports\":" + tetherPorts +
                   ",\"live_running\":" + (_camera.LiveRunning ? "true" : "false") +
                   ",\"shutter_watch_active\":" + (connected ? "true" : "false") +
                   ",\"hint\":\"" + JsonEsc(hint) + "\"}";
        }

        private static string CorsHeaders(string origin)
        {
            string allowOrigin = string.IsNullOrEmpty(origin) ? "*" : origin;
            return "Access-Control-Allow-Origin: " + allowOrigin + "\r\n" +
                   (string.IsNullOrEmpty(origin) ? "" : "Vary: Origin\r\n") +
                   "Access-Control-Allow-Credentials: true\r\n" +
                   "Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS\r\n" +
                   "Access-Control-Allow-Headers: Content-Type, X-Team-Password, X-Team-Token\r\n" +
                   "Access-Control-Allow-Private-Network: true\r\n";
        }

        private static void WriteResponse(NetworkStream ns, int status, string statusText, string contentType, byte[] body, string origin)
        {
            byte[] data = body ?? new byte[0];
            string hdr = "HTTP/1.1 " + status + " " + statusText + "\r\n" +
                         CorsHeaders(origin) +
                         "Content-Type: " + contentType + "\r\n" +
                         "Content-Length: " + data.Length + "\r\n" +
                         "Cache-Control: no-store\r\n" +
                         "Connection: close\r\n\r\n";
            byte[] hdrBytes = Encoding.ASCII.GetBytes(hdr);
            ns.Write(hdrBytes, 0, hdrBytes.Length);
            if (data.Length > 0) ns.Write(data, 0, data.Length);
            ns.Flush();
        }

        private static void WriteJson(NetworkStream ns, int status, string statusText, string json, string origin)
        {
            WriteResponse(ns, status, statusText, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json), origin);
        }

        private void HandleClient(object state)
        {
            TcpClient client = (TcpClient)state;
            try
            {
                client.ReceiveTimeout = 10000;
                NetworkStream ns = client.GetStream();
                MemoryStream headerBuf = new MemoryStream();
                byte[] one = new byte[1];
                int matched = 0;
                while (headerBuf.Length < 65536)
                {
                    int n = ns.Read(one, 0, 1);
                    if (n <= 0) break;
                    headerBuf.WriteByte(one[0]);
                    byte b = one[0];
                    if ((matched == 0 && b == '\r') || (matched == 1 && b == '\n') || (matched == 2 && b == '\r') || (matched == 3 && b == '\n'))
                    {
                        matched++;
                        if (matched == 4) break;
                    }
                    else
                    {
                        matched = (b == '\r') ? 1 : 0;
                    }
                }
                string rawHdr = Encoding.ASCII.GetString(headerBuf.ToArray());
                string[] lines = rawHdr.Split(new string[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
                if (lines.Length == 0) return;

                string[] reqParts = lines[0].Split(' ');
                if (reqParts.Length < 2) return;
                string method = reqParts[0].ToUpperInvariant();
                string rawTarget = reqParts[1];
                string path = rawTarget.Split('?')[0];

                string origin = "";
                int contentLen = 0;
                for (int i = 1; i < lines.Length; i++)
                {
                    int idx = lines[i].IndexOf(':');
                    if (idx <= 0) continue;
                    string hk = lines[i].Substring(0, idx).Trim().ToLowerInvariant();
                    string hv = lines[i].Substring(idx + 1).Trim();
                    if (hk == "origin") origin = hv;
                    else if (hk == "content-length") int.TryParse(hv, out contentLen);
                }

                string bodyStr = "";
                if (contentLen > 0 && contentLen < 1048576)
                {
                    byte[] bodyBytes = new byte[contentLen];
                    int readTotal = 0;
                    while (readTotal < contentLen)
                    {
                        int r = ns.Read(bodyBytes, readTotal, contentLen - readTotal);
                        if (r <= 0) break;
                        readTotal += r;
                    }
                    bodyStr = Encoding.UTF8.GetString(bodyBytes, 0, readTotal);
                }

                if (method == "OPTIONS")
                {
                    string optHdr = "HTTP/1.1 204 No Content\r\n" + CorsHeaders(origin) + "Content-Length: 0\r\nConnection: close\r\n\r\n";
                    byte[] ob = Encoding.ASCII.GetBytes(optHdr);
                    ns.Write(ob, 0, ob.Length);
                    ns.Flush();
                    return;
                }

                if (path == "/api/auth/me" && method == "GET")
                {
                    WriteJson(ns, 200, "OK", "{\"authenticated\":true,\"backend\":\"local-sqlite\",\"db_configured\":true,\"bridge\":\"windows-wpd\"}", origin);
                    return;
                }

                if (path == "/api/status" && method == "GET")
                {
                    if (!_camera.Connected) _camera.EnsureConnected();
                    WriteJson(ns, 200, "OK", "{\"backend\":\"local-sqlite\",\"db_configured\":true,\"camera\":" + BuildCameraJson() + "}", origin);
                    return;
                }

                if (path == "/api/camera/tether" && method == "POST")
                {
                    bool enable = bodyStr.Contains("\"enabled\":true") || bodyStr.Contains("\"enabled\": true");
                    _camera.TetherRunning = enable;
                    WriteJson(ns, 200, "OK", "{\"camera\":" + BuildCameraJson() + "}", origin);
                    return;
                }

                if (path == "/api/capture" && method == "POST")
                {
                    try
                    {
                        byte[] jpeg = _camera.CapturePhoto();
                        CachedPhoto saved = StorePhoto(jpeg, _camera.Label);
                        string json = "{\"photo\":{\"id\":\"" + JsonEsc(saved.Id) +
                                      "\",\"original_url\":\"/media/originals/" + JsonEsc(saved.Id) +
                                      ".jpg\",\"source\":\"" + JsonEsc(saved.Source) +
                                      "\"},\"print_job\":null,\"stats\":{}}";
                        WriteJson(ns, 201, "Created", json, origin);
                    }
                    catch (Exception ex)
                    {
                        WriteJson(ns, 400, "Bad Request", "{\"error\":\"" + JsonEsc(ex.Message) + "\"}", origin);
                    }
                    return;
                }

                if (path.StartsWith("/media/originals/") && method == "GET")
                {
                    string file = path.Substring("/media/originals/".Length);
                    string id = file.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase)
                        ? file.Substring(0, file.Length - 4)
                        : file;
                    CachedPhoto item = GetPhoto(id);
                    if (item == null)
                    {
                        WriteJson(ns, 404, "Not Found", "{\"error\":\"Photo not found\"}", origin);
                        return;
                    }
                    WriteResponse(ns, 200, "OK", "image/jpeg", item.JpegBytes, origin);
                    return;
                }

                if (path == "/api/camera/live" && method == "GET")
                {
                    if (!_camera.BeginLiveView())
                    {
                        WriteJson(ns, 503, "Service Unavailable", "{\"error\":\"Canon camera is not connected.\"}", origin);
                        return;
                    }
                    try
                    {
                        byte[] firstFrame = null;
                        for (int tries = 0; tries < 25 && !_stopping && client.Connected; tries++)
                        {
                            firstFrame = _camera.GetLiveViewFrame();
                            if (firstFrame != null && firstFrame.Length > 0) break;
                            Thread.Sleep(100);
                        }
                        if (firstFrame == null || firstFrame.Length == 0)
                        {
                            WriteJson(ns, 503, "Service Unavailable", "{\"error\":\"Canon live view unavailable over WPD. Physical shutter still works.\"}", origin);
                            return;
                        }

                        string hdr = "HTTP/1.1 200 OK\r\n" +
                                     CorsHeaders(origin) +
                                     "Content-Type: multipart/x-mixed-replace; boundary=frame\r\n" +
                                     "Cache-Control: no-store, no-cache, must-revalidate\r\n" +
                                     "Pragma: no-cache\r\n" +
                                     "Connection: close\r\n\r\n";
                        byte[] hb = Encoding.ASCII.GetBytes(hdr);
                        ns.Write(hb, 0, hb.Length);
                        ns.Flush();

                        byte[] pending = firstFrame;
                        while (!_stopping && client.Connected)
                        {
                            byte[] frame = pending ?? _camera.GetLiveViewFrame();
                            pending = null;
                            if (frame != null && frame.Length > 0)
                            {
                                string fh = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + frame.Length + "\r\n\r\n";
                                byte[] fhb = Encoding.ASCII.GetBytes(fh);
                                ns.Write(fhb, 0, fhb.Length);
                                ns.Write(frame, 0, frame.Length);
                                ns.Write(new byte[] { (byte)'\r', (byte)'\n' }, 0, 2);
                                ns.Flush();
                            }
                            Thread.Sleep(35);
                        }
                    }
                    catch { }
                    finally
                    {
                        _camera.EndLiveView();
                    }
                    return;
                }

                if (path == "/api/events" && method == "GET")
                {
                    Queue<string> q = new Queue<string>();
                    lock (_sseLock) { _sseClients.Add(q); }
                    try
                    {
                        string hdr = "HTTP/1.1 200 OK\r\n" +
                                     CorsHeaders(origin) +
                                     "Content-Type: text/event-stream; charset=utf-8\r\n" +
                                     "Cache-Control: no-store, no-cache\r\n" +
                                     "Connection: close\r\n\r\n";
                        byte[] hb = Encoding.ASCII.GetBytes(hdr);
                        ns.Write(hb, 0, hb.Length);
                        byte[] hello = Encoding.ASCII.GetBytes(": connected\n\n");
                        ns.Write(hello, 0, hello.Length);
                        ns.Flush();

                        int idle = 0;
                        while (!_stopping && client.Connected)
                        {
                            string msg = null;
                            lock (_sseLock)
                            {
                                if (q.Count > 0) msg = q.Dequeue();
                            }
                            if (msg != null)
                            {
                                byte[] mb = Encoding.UTF8.GetBytes(msg);
                                ns.Write(mb, 0, mb.Length);
                                ns.Flush();
                                idle = 0;
                            }
                            else
                            {
                                Thread.Sleep(150);
                                idle += 150;
                                if (idle >= 12000)
                                {
                                    byte[] ping = Encoding.ASCII.GetBytes(": ping\n\n");
                                    ns.Write(ping, 0, ping.Length);
                                    ns.Flush();
                                    idle = 0;
                                }
                            }
                        }
                    }
                    catch { }
                    finally
                    {
                        lock (_sseLock) { _sseClients.Remove(q); }
                    }
                    return;
                }

                WriteJson(ns, 404, "Not Found", "{\"error\":\"Endpoint not found\"}", origin);
            }
            catch { }
            finally
            {
                try { client.Close(); } catch { }
            }
        }
    }
}
'@

Add-Type -TypeDefinition $cs -Language CSharp
$server = New-Object GradBoothWindowsBridge.GradBoothWpdServer 8000
try {
    [Console]::add_CancelKeyPress({
        param($s, $e)
        $e.Cancel = $true
        $server.Stop()
    })
} catch {}
try {
    $server.Start()
} finally {
    $server.Stop()
}
