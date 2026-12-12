(() => {
  "use strict";

  const CANON_VID = 0x04a9;

  const PTP_TYPE = {
    CMD: 1,
    DATA: 2,
    RESP: 3,
    EVENT: 4,
  };

  const PTP_RESP = {
    OK: 0x2001,
    GENERAL_ERROR: 0x2002,
    SESSION_NOT_OPEN: 0x2003,
    INVALID_TRANSACTION_ID: 0x2004,
    OPERATION_NOT_SUPPORTED: 0x2005,
    PARAMETER_NOT_SUPPORTED: 0x2006,
    INCOMPLETE_TRANSFER: 0x2007,
    INVALID_OBJECT_HANDLE: 0x2009,
    DEVICE_BUSY: 0x2019,
    SESSION_ALREADY_OPEN: 0x201e,
    EOS_DEVICE_BUSY: 0xa102,
  };

  const PTP_OP = {
    GET_DEVICE_INFO: 0x1001,
    OPEN_SESSION: 0x1002,
    CLOSE_SESSION: 0x1003,
    GET_OBJECT_INFO: 0x1008,
    GET_OBJECT: 0x1009,
    INITIATE_CAPTURE: 0x100e,
    EOS_GET_PARTIAL_OBJECT: 0x9107,
    EOS_REMOTE_RELEASE: 0x910f,
    EOS_SET_DEVICE_PROP_VALUE_EX: 0x9110,
    EOS_SET_REMOTE_MODE: 0x9114,
    EOS_SET_EVENT_MODE: 0x9115,
    EOS_GET_EVENT: 0x9116,
    EOS_TRANSFER_COMPLETE: 0x9117,
    EOS_CANCEL_TRANSFER: 0x9118,
    EOS_REMOTE_RELEASE_ON: 0x9128,
    EOS_REMOTE_RELEASE_OFF: 0x9129,
    EOS_GET_VIEWFINDER_DATA: 0x9153,
  };

  const EOS_PROP = {
    CAPTURE_DESTINATION: 0xd11c,
    LIVEVIEW_OUTPUT: 0xd1b0,
    LIVEVIEW_MODE: 0xd1b3,
  };

  const EOS_DEST = {
    CARD: 0x02,
    HOST: 0x04,
    CARD_AND_HOST: 0x06,
  };

  const EOS_LV_OUT = {
    OFF: 0x00,
    PC: 0x02,
    TFT_AND_PC: 0x03,
  };

  const EOS_EVENT = {
    OBJECT_ADDED_EX: 0xc181,
    REQUEST_OBJECT_TRANSFER: 0xc186,
    OBJECT_ADDED_EX64: 0xc1a7,
    REQUEST_OBJECT_TRANSFER64: 0xc1a9,
  };

  const JPEG_FORMATS = new Set([0x3801, 0x3808]);

  function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    return new Uint8Array(0);
  }

  function shortCameraLabel(model) {
    const cleaned = String(model || "").trim().replace(/\s+/g, " ");
    if (!cleaned) return "Canon USB";
    return cleaned.replace(/^Canon\s+EOS\s+/i, "Canon ");
  }

  function buildContainer(type, code, txId, paramsOrPayload) {
    const isParams = Array.isArray(paramsOrPayload) || paramsOrPayload == null;
    if (isParams) {
      const params = paramsOrPayload || [];
      const len = 12 + params.length * 4;
      const buf = new Uint8Array(len);
      const view = new DataView(buf.buffer);
      view.setUint32(0, len, true);
      view.setUint16(4, type, true);
      view.setUint16(6, code, true);
      view.setUint32(8, txId >>> 0, true);
      for (let i = 0; i < params.length; i += 1) {
        view.setUint32(12 + i * 4, params[i] >>> 0, true);
      }
      return buf;
    }
    const payload = toUint8Array(paramsOrPayload);
    const len = 12 + payload.byteLength;
    const buf = new Uint8Array(len);
    const view = new DataView(buf.buffer);
    view.setUint32(0, len, true);
    view.setUint16(4, type, true);
    view.setUint16(6, code, true);
    view.setUint32(8, txId >>> 0, true);
    buf.set(payload, 12);
    return buf;
  }

  function parseContainer(input) {
    const bytes = toUint8Array(input);
    if (bytes.byteLength < 12) {
      throw new Error(`Invalid PTP container (${bytes.byteLength} bytes)`);
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = view.getUint32(0, true);
    const type = view.getUint16(4, true);
    const code = view.getUint16(6, true);
    const txId = view.getUint32(8, true);
    const payload = bytes.subarray(12, Math.min(length, bytes.byteLength));
    const params = [];
    if (type === PTP_TYPE.CMD || type === PTP_TYPE.RESP || type === PTP_TYPE.EVENT) {
      for (let off = 0; off + 4 <= payload.byteLength; off += 4) {
        params.push(
          new DataView(payload.buffer, payload.byteOffset + off, 4).getUint32(0, true)
        );
      }
    }
    return { length, type, code, txId, params, payload };
  }

  function readPtpString(view, offset) {
    if (offset >= view.byteLength) return { value: "", next: view.byteLength };
    const count = view.getUint8(offset);
    let pos = offset + 1;
    if (count === 0) return { value: "", next: pos };
    const chars = [];
    for (let i = 0; i < count; i += 1) {
      if (pos + 2 > view.byteLength) break;
      const ch = view.getUint16(pos, true);
      pos += 2;
      if (ch !== 0) chars.push(String.fromCharCode(ch));
    }
    return { value: chars.join(""), next: pos };
  }

  function readPtpUint16Array(view, offset) {
    if (offset + 4 > view.byteLength) return { values: [], next: view.byteLength };
    const count = view.getUint32(offset, true);
    let pos = offset + 4;
    const values = [];
    for (let i = 0; i < count; i += 1) {
      if (pos + 2 > view.byteLength) break;
      values.push(view.getUint16(pos, true));
      pos += 2;
    }
    return { values, next: pos };
  }

  function parseDeviceInfo(input) {
    const bytes = toUint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 0;
    if (pos + 8 > view.byteLength) {
      return { manufacturer: "", model: "", label: "Canon USB", opsSupported: new Set() };
    }
    pos += 2; // standardVersion
    pos += 4; // vendorExtensionId
    pos += 2; // vendorExtensionVersion
    pos = readPtpString(view, pos).next; // vendorExtensionDesc
    if (pos + 2 <= view.byteLength) pos += 2; // functionalMode

    const ops = readPtpUint16Array(view, pos);
    pos = ops.next;
    pos = readPtpUint16Array(view, pos).next; // eventsSupported
    pos = readPtpUint16Array(view, pos).next; // devicePropertiesSupported
    pos = readPtpUint16Array(view, pos).next; // captureFormats
    pos = readPtpUint16Array(view, pos).next; // imageFormats

    const mfg = readPtpString(view, pos);
    pos = mfg.next;
    const mdl = readPtpString(view, pos);
    pos = mdl.next;
    const devVer = readPtpString(view, pos);
    pos = devVer.next;
    const serial = readPtpString(view, pos);

    const model = mdl.value.trim();
    const manufacturer = mfg.value.trim();
    return {
      manufacturer,
      model,
      deviceVersion: devVer.value.trim(),
      serialNumber: serial.value.trim(),
      label: shortCameraLabel(model || manufacturer || "Canon USB"),
      opsSupported: new Set(ops.values),
    };
  }

  function parseEosEvents(input) {
    const bytes = toUint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const events = [];
    let pos = 0;
    while (pos + 8 <= view.byteLength) {
      const size = view.getUint32(pos, true);
      const code = view.getUint32(pos + 4, true);
      if (size < 8 || pos + size > view.byteLength) break;

      if (code === EOS_EVENT.OBJECT_ADDED_EX || code === EOS_EVENT.OBJECT_ADDED_EX64) {
        if (size >= 12) {
          events.push({
            code,
            kind: "card",
            handle: view.getUint32(pos + 8, true),
            storageId: size >= 16 ? view.getUint32(pos + 12, true) : 0,
            format: size >= 18 ? view.getUint16(pos + 16, true) : 0,
            size: size >= 32 ? view.getUint32(pos + 28, true) : 0,
          });
        }
      } else if (
        code === EOS_EVENT.REQUEST_OBJECT_TRANSFER ||
        code === EOS_EVENT.REQUEST_OBJECT_TRANSFER64
      ) {
        if (size >= 12) {
          events.push({
            code,
            kind: "host",
            handle: view.getUint32(pos + 8, true),
            format: size >= 14 ? view.getUint16(pos + 12, true) : 0,
            size: size >= 24 ? view.getUint32(pos + 20, true) : 0,
          });
        }
      }
      pos += size;
    }
    return events;
  }

  function parseObjectInfo(input) {
    const bytes = toUint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.byteLength < 12) {
      return { format: 0, size: 0 };
    }
    return {
      format: view.getUint16(4, true),
      size: view.getUint32(8, true),
    };
  }

  function isJpegBytes(input) {
    const bytes = toUint8Array(input);
    return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
  }

  function formatClaimError(err) {
    const msg = String(err?.message || err || "");
    const name = String(err?.name || "");
    const ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
    const isWin = /Windows/i.test(ua);
    const isMac = /Macintosh|Mac OS/i.test(ua);

    if (
      name === "SecurityError" ||
      name === "NetworkError" ||
      /claim|access|denied|busy|security|protected|unable to claim/i.test(msg)
    ) {
      if (isWin) {
        return (
          "Windows is holding the Canon USB driver (WPD), causing 'Access denied'. To fix: " +
          "(1) Replace the camera driver with WinUSB using Zadig (zadig.akeo.ie -> Options -> List All Devices -> Canon camera -> WinUSB -> Replace Driver, then replug USB), OR " +
          "(2) Install Canon EOS Webcam Utility and select 'Webcam', OR " +
          "(3) Use Canon EOS Utility + 'Watch folder'."
        );
      }
      if (isMac) {
        return (
          "macOS Photos / Image Capture (PTPCamera) is holding the Canon camera. " +
          "Close Photos / Image Capture or run 'killall PTPCamera' and retry, or run Start_Photo_Booth.command."
        );
      }
      return (
        "Linux is blocking WebUSB access (gvfs mount or udev permissions). " +
        "Unmount the camera ('gio mount -s gphoto2') and add udev rule SUBSYSTEM==\"usb\", ATTR{idVendor}==\"04a9\", MODE=\"0666\" in /etc/udev/rules.d/99-canon-webusb.rules, or run python3 app.py as the local bridge."
      );
    }
    return msg || "Could not connect to Canon USB camera.";
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  class CanonWebUsbController {
    constructor() {
      this.device = null;
      this.ifaceNumber = 0;
      this.epIn = null;
      this.epOut = null;
      this.txId = 1;
      this.connected = false;
      this.model = "";
      this.label = "Canon USB";
      this.opsSupported = new Set();
      this._queue = Promise.resolve();
      this._liveRunning = false;
      this._liveTimer = null;
      this._tetherRunning = false;
      this._tetherTimer = null;
      this._capturing = false;
      this._liveTick = 0;
      this.onShutterPhoto = null;
      this.onDisconnect = null;
      this._disconnectHandler = null;
    }

    static isSupported() {
      return typeof navigator !== "undefined" && Boolean(navigator.usb);
    }

    _enqueue(fn) {
      const run = this._queue.then(fn, fn);
      this._queue = run.catch(() => {});
      return run;
    }

    _nextTxId() {
      const id = this.txId;
      this.txId = (this.txId + 1) >>> 0;
      if (this.txId === 0) this.txId = 1;
      return id;
    }

    async _writeContainer(buf) {
      if (!this.device || !this.epOut) throw new Error("Canon USB is not connected");
      const out = toUint8Array(buf);
      await this.device.transferOut(this.epOut.endpointNumber, out);
      const pkt = this.epOut.packetSize || 512;
      if (out.byteLength > 0 && out.byteLength % pkt === 0) {
        await this.device.transferOut(this.epOut.endpointNumber, new Uint8Array(0));
      }
    }

    async _readTransfer(length) {
      let res = await this.device.transferIn(this.epIn.endpointNumber, length);
      if (res.status === "stall") {
        await this.device.clearHalt("in", this.epIn.endpointNumber);
        res = await this.device.transferIn(this.epIn.endpointNumber, length);
      }
      if (res.status !== "ok" && res.status !== "babble") {
        throw new Error(`USB transfer failed (${res.status})`);
      }
      return res.data ? toUint8Array(res.data) : new Uint8Array(0);
    }

    async _readContainer() {
      if (!this.device || !this.epIn) throw new Error("Canon USB is not connected");
      const pkt = this.epIn.packetSize || 512;
      const first = await this._readTransfer(Math.max(4096, pkt));
      if (first.byteLength < 12) {
        throw new Error(`Short PTP header (${first.byteLength} bytes)`);
      }
      const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
      const totalLen = view.getUint32(0, true);
      if (totalLen <= first.byteLength) {
        return parseContainer(first);
      }

      const full = new Uint8Array(totalLen);
      full.set(first, 0);
      let offset = first.byteLength;
      while (offset < totalLen) {
        const remaining = totalLen - offset;
        const reqLen = Math.min(262144, remaining + pkt);
        const chunk = await this._readTransfer(reqLen);
        if (chunk.byteLength === 0) break;
        const take = Math.min(chunk.byteLength, remaining);
        full.set(chunk.subarray(0, take), offset);
        offset += take;
        if (chunk.byteLength < reqLen) break;
      }
      return parseContainer(full);
    }

    async _ptpRaw(code, params = [], dataOut = null) {
      const txId = this._nextTxId();
      await this._writeContainer(buildContainer(PTP_TYPE.CMD, code, txId, params));
      if (dataOut != null) {
        await this._writeContainer(buildContainer(PTP_TYPE.DATA, code, txId, dataOut));
      }
      let data = null;
      while (true) {
        const pkt = await this._readContainer();
        if (pkt.type === PTP_TYPE.DATA) {
          data = pkt.payload;
          continue;
        }
        if (pkt.type === PTP_TYPE.RESP) {
          return { code: pkt.code, params: pkt.params, data };
        }
      }
    }

    _ptp(code, params = [], dataOut = null) {
      return this._enqueue(() => this._ptpRaw(code, params, dataOut));
    }

    async _setEosPropRaw(propCode, value) {
      const payload = new Uint8Array(12);
      const view = new DataView(payload.buffer);
      view.setUint32(0, 12, true);
      view.setUint32(4, propCode >>> 0, true);
      view.setUint32(8, value >>> 0, true);
      return this._ptpRaw(PTP_OP.EOS_SET_DEVICE_PROP_VALUE_EX, [], payload);
    }

    async requestAndConnect() {
      if (!CanonWebUsbController.isSupported()) {
        throw new Error("Direct Canon USB requires Chrome or Edge over HTTPS / localhost.");
      }
      const device = await navigator.usb.requestDevice({
        filters: [
          { vendorId: CANON_VID },
          { classCode: 6, subclassCode: 1, protocolCode: 1 },
        ],
      });
      await this.connectDevice(device);
      return this.getStatus();
    }

    async tryAutoReconnect() {
      if (!CanonWebUsbController.isSupported() || this.connected) return false;
      try {
        const devices = await navigator.usb.getDevices();
        const match = devices.find((d) => {
          if (d.vendorId === CANON_VID) return true;
          return (d.configurations || []).some((cfg) =>
            (cfg.interfaces || []).some((iface) =>
              (iface.alternates || []).some((alt) => alt.interfaceClass === 6)
            )
          );
        });
        if (!match) return false;
        await this.connectDevice(match);
        return true;
      } catch {
        return false;
      }
    }

    async connectDevice(device) {
      if (this.connected) await this.disconnect();

      this.device = device;
      this.txId = 1;
      try {
        try {
          if (!device.opened) await device.open();
          if (!device.configuration) {
            const cfgVal = device.configurations?.[0]?.configurationValue ?? 1;
            await device.selectConfiguration(cfgVal);
          }
        } catch (err) {
          throw new Error(formatClaimError(err));
        }

        let foundIface = null;
        let foundAlt = null;
        let foundEpIn = null;
        let foundEpOut = null;
        let foundIsPtp = false;
        const ifaces = device.configuration?.interfaces || [];
        for (const iface of ifaces) {
          for (const alt of iface.alternates || []) {
            const epIn = (alt.endpoints || []).find(
              (e) => e.direction === "in" && e.type === "bulk"
            );
            const epOut = (alt.endpoints || []).find(
              (e) => e.direction === "out" && e.type === "bulk"
            );
            if (!epIn || !epOut) continue;
            if (alt.interfaceClass === 6 || !foundIface) {
              foundIface = iface;
              foundAlt = alt;
              foundEpIn = epIn;
              foundEpOut = epOut;
              foundIsPtp = alt.interfaceClass === 6;
              if (foundIsPtp) break;
            }
          }
          if (foundIsPtp) break;
        }

        if (!foundIface || !foundAlt || !foundEpIn || !foundEpOut) {
          throw new Error("No PTP camera interface found on this USB device.");
        }

        this.ifaceNumber = foundIface.interfaceNumber;
        this.epIn = foundEpIn;
        this.epOut = foundEpOut;

        try {
          await device.claimInterface(this.ifaceNumber);
          if (foundIface.alternate?.alternateSetting !== foundAlt.alternateSetting) {
            await device.selectAlternateInterface(this.ifaceNumber, foundAlt.alternateSetting);
          }
        } catch (err) {
          throw new Error(formatClaimError(err));
        }

        await this._enqueue(async () => {
          const openRes = await this._ptpRaw(PTP_OP.OPEN_SESSION, [1]);
          if (
            openRes.code !== PTP_RESP.OK &&
            openRes.code !== PTP_RESP.SESSION_ALREADY_OPEN
          ) {
            throw new Error(`Camera refused PTP session (0x${openRes.code.toString(16)})`);
          }

          const infoRes = await this._ptpRaw(PTP_OP.GET_DEVICE_INFO);
          if (infoRes.code === PTP_RESP.OK && infoRes.data) {
            const info = parseDeviceInfo(infoRes.data);
            this.model = info.model || device.productName || "Canon EOS";
            this.label = shortCameraLabel(this.model);
            this.opsSupported = info.opsSupported;
          } else {
            this.model = device.productName || "Canon EOS";
            this.label = shortCameraLabel(this.model);
            this.opsSupported = new Set();
          }

          const isCanon =
            device.vendorId === CANON_VID ||
            this.opsSupported.has(PTP_OP.EOS_SET_REMOTE_MODE);
          if (isCanon) {
            await this._ptpRaw(PTP_OP.EOS_SET_REMOTE_MODE, [1]).catch(() => {});
            await this._ptpRaw(PTP_OP.EOS_SET_EVENT_MODE, [1]).catch(() => {});
            for (const dest of [
              EOS_DEST.CARD_AND_HOST,
              EOS_DEST.HOST,
              EOS_DEST.CARD,
            ]) {
              const dr = await this._setEosPropRaw(
                EOS_PROP.CAPTURE_DESTINATION,
                dest
              ).catch(() => null);
              if (dr && dr.code === PTP_RESP.OK) break;
            }
            await this._ptpRaw(PTP_OP.EOS_GET_EVENT).catch(() => {});
            await this._ptpRaw(PTP_OP.EOS_GET_EVENT).catch(() => {});
          }
        });

        this.connected = true;
        this._registerDisconnectListener();
      } catch (err) {
        await this.disconnect().catch(() => {});
        throw err;
      }
    }

    _registerDisconnectListener() {
      if (!CanonWebUsbController.isSupported()) return;
      if (this._disconnectHandler) {
        navigator.usb.removeEventListener("disconnect", this._disconnectHandler);
      }
      this._disconnectHandler = (ev) => {
        if (ev.device !== this.device) return;
        this._cleanupDisconnected();
      };
      navigator.usb.addEventListener("disconnect", this._disconnectHandler);
    }

    _cleanupDisconnected() {
      this._liveRunning = false;
      this._tetherRunning = false;
      if (this._liveTimer) {
        clearTimeout(this._liveTimer);
        this._liveTimer = null;
      }
      if (this._tetherTimer) {
        clearTimeout(this._tetherTimer);
        this._tetherTimer = null;
      }
      this.connected = false;
      this.device = null;
      this.epIn = null;
      this.epOut = null;
      if (this._disconnectHandler && CanonWebUsbController.isSupported()) {
        navigator.usb.removeEventListener("disconnect", this._disconnectHandler);
        this._disconnectHandler = null;
      }
      if (typeof this.onDisconnect === "function") {
        this.onDisconnect();
      }
    }

    async _downloadPhotoEventRaw(ev) {
      if (!ev || !ev.handle) return null;
      if (ev.kind === "host") {
        if (ev.format && !JPEG_FORMATS.has(ev.format)) {
          await this._ptpRaw(PTP_OP.EOS_CANCEL_TRANSFER, [ev.handle]).catch(() => {});
          return null;
        }
        const chunks = [];
        let offset = 0;
        const total = ev.size > 0 ? ev.size : 0;
        const chunkSize = 0x100000;
        while (true) {
          const toRead = total > 0 ? Math.min(chunkSize, total - offset) : chunkSize;
          if (total > 0 && toRead <= 0) break;
          const res = await this._ptpRaw(PTP_OP.EOS_GET_PARTIAL_OBJECT, [
            ev.handle,
            offset,
            toRead,
          ]);
          if (res.code !== PTP_RESP.OK || !res.data || res.data.byteLength === 0) {
            break;
          }
          chunks.push(res.data);
          offset += res.data.byteLength;
          if (total > 0 && offset >= total) break;
          if (res.data.byteLength < toRead) break;
        }
        await this._ptpRaw(PTP_OP.EOS_TRANSFER_COMPLETE, [ev.handle]).catch(() => {});
        if (chunks.length === 0) return null;
        const combined = new Uint8Array(offset);
        let pos = 0;
        for (const c of chunks) {
          combined.set(c, pos);
          pos += c.byteLength;
        }
        return isJpegBytes(combined)
          ? new Blob([combined], { type: "image/jpeg" })
          : null;
      }

      // SD card event: verify format with GetObjectInfo, then GetObject
      const infoRes = await this._ptpRaw(PTP_OP.GET_OBJECT_INFO, [ev.handle]).catch(
        () => null
      );
      if (infoRes?.code === PTP_RESP.OK && infoRes.data) {
        const objInfo = parseObjectInfo(infoRes.data);
        if (objInfo.format && !JPEG_FORMATS.has(objInfo.format)) return null;
      } else if (ev.format && !JPEG_FORMATS.has(ev.format)) {
        return null;
      }

      const objRes = await this._ptpRaw(PTP_OP.GET_OBJECT, [ev.handle]);
      if (objRes.code !== PTP_RESP.OK || !objRes.data || !isJpegBytes(objRes.data)) {
        return null;
      }
      return new Blob([objRes.data], { type: "image/jpeg" });
    }

    async _pollShutterEventsRaw() {
      const evRes = await this._ptpRaw(PTP_OP.EOS_GET_EVENT);
      if (evRes.code !== PTP_RESP.OK || !evRes.data) return [];
      const parsed = parseEosEvents(evRes.data);
      const blobs = [];
      for (const ev of parsed) {
        const blob = await this._downloadPhotoEventRaw(ev).catch(() => null);
        if (blob) blobs.push(blob);
      }
      return blobs;
    }

    async startLiveView(onFrameBlob) {
      if (!this.connected) return;
      if (this._liveRunning) return;
      this._liveRunning = true;
      this._liveTick = 0;

      await this._enqueue(async () => {
        await this._setEosPropRaw(EOS_PROP.LIVEVIEW_MODE, 1).catch(() => {});
        const outRes = await this._setEosPropRaw(
          EOS_PROP.LIVEVIEW_OUTPUT,
          EOS_LV_OUT.TFT_AND_PC
        ).catch(() => null);
        if (!outRes || outRes.code !== PTP_RESP.OK) {
          await this._setEosPropRaw(EOS_PROP.LIVEVIEW_OUTPUT, EOS_LV_OUT.PC).catch(
            () => {}
          );
        }
      });

      const tick = async () => {
        if (!this._liveRunning || !this.connected) return;
        try {
          if (!this._capturing) {
            let frameBytes = null;
            let shutterBlobs = [];
            await this._enqueue(async () => {
              if (!this._liveRunning || this._capturing || !this.connected) return;
              const vf = await this._ptpRaw(PTP_OP.EOS_GET_VIEWFINDER_DATA, [
                0x00100000,
              ]).catch(() => null);
              if (vf?.code === PTP_RESP.OK && vf.data && isJpegBytes(vf.data)) {
                frameBytes = vf.data;
              }
              this._liveTick += 1;
              if (this._liveTick % 5 === 0 && typeof this.onShutterPhoto === "function") {
                shutterBlobs = await this._pollShutterEventsRaw().catch(() => []);
              }
            });
            if (frameBytes && typeof onFrameBlob === "function" && this._liveRunning) {
              onFrameBlob(new Blob([frameBytes], { type: "image/jpeg" }));
            }
            for (const blob of shutterBlobs) {
              if (typeof this.onShutterPhoto === "function") {
                Promise.resolve(this.onShutterPhoto(blob, this.label)).catch(() => {});
              }
            }
          }
        } catch {
          // ignore transient busy frames
        } finally {
          if (this._liveRunning && this.connected) {
            this._liveTimer = setTimeout(tick, 45);
          }
        }
      };

      this._liveTimer = setTimeout(tick, 30);
    }

    async stopLiveView() {
      this._liveRunning = false;
      if (this._liveTimer) {
        clearTimeout(this._liveTimer);
        this._liveTimer = null;
      }
      if (!this.connected) return;
      await this._enqueue(async () => {
        await this._setEosPropRaw(EOS_PROP.LIVEVIEW_OUTPUT, EOS_LV_OUT.OFF).catch(
          () => {}
        );
      }).catch(() => {});
    }

    setTetherRunning(enabled) {
      const next = Boolean(enabled);
      this._tetherRunning = next;
      if (this._tetherTimer) {
        clearTimeout(this._tetherTimer);
        this._tetherTimer = null;
      }
      if (!next || !this.connected) return;

      const poll = async () => {
        if (!this._tetherRunning || !this.connected) return;
        try {
          if (!this._liveRunning && !this._capturing) {
            const blobs = await this._enqueue(() => this._pollShutterEventsRaw());
            for (const blob of blobs) {
              if (typeof this.onShutterPhoto === "function") {
                Promise.resolve(this.onShutterPhoto(blob, `${this.label} (Tether)`)).catch(
                  () => {}
                );
              }
            }
          }
        } catch {
          // ignore transient tether poll errors
        } finally {
          if (this._tetherRunning && this.connected) {
            this._tetherTimer = setTimeout(poll, 300);
          }
        }
      };

      this._tetherTimer = setTimeout(poll, 250);
    }

    async capturePhoto() {
      if (!this.connected) {
        throw new Error("Canon USB camera is not connected.");
      }
      this._capturing = true;
      try {
        return await this._enqueue(async () => {
          // Drain stale events before firing shutter
          await this._ptpRaw(PTP_OP.EOS_GET_EVENT).catch(() => {});

          let fired = false;
          if (this.opsSupported.has(PTP_OP.EOS_REMOTE_RELEASE_ON) || this.opsSupported.size === 0) {
            for (let attempt = 0; attempt < 3; attempt += 1) {
              const half = await this._ptpRaw(PTP_OP.EOS_REMOTE_RELEASE_ON, [1, 0]).catch(
                () => null
              );
              await delay(180);
              const full = await this._ptpRaw(PTP_OP.EOS_REMOTE_RELEASE_ON, [2, 0]).catch(
                () => null
              );
              await delay(150);
              await this._ptpRaw(PTP_OP.EOS_REMOTE_RELEASE_OFF, [2]).catch(() => {});
              await this._ptpRaw(PTP_OP.EOS_REMOTE_RELEASE_OFF, [1]).catch(() => {});
              if (full && full.code === PTP_RESP.OK) {
                fired = true;
                break;
              }
              if (
                half &&
                (half.code === PTP_RESP.DEVICE_BUSY ||
                  half.code === PTP_RESP.EOS_DEVICE_BUSY ||
                  full?.code === PTP_RESP.DEVICE_BUSY ||
                  full?.code === PTP_RESP.EOS_DEVICE_BUSY)
              ) {
                await delay(300);
                continue;
              }
              if (full && full.code !== PTP_RESP.OPERATION_NOT_SUPPORTED) {
                break;
              }
              break;
            }
          }

          if (!fired) {
            const rel = await this._ptpRaw(PTP_OP.EOS_REMOTE_RELEASE).catch(() => null);
            if (rel && rel.code === PTP_RESP.OK) {
              fired = true;
            } else {
              const init = await this._ptpRaw(PTP_OP.INITIATE_CAPTURE, [0, 0]).catch(
                () => null
              );
              if (init && init.code === PTP_RESP.OK) fired = true;
            }
          }

          if (!fired) {
            throw new Error(
              "Camera did not accept shutter release (check focus mode or lens cap)."
            );
          }

          const deadline = Date.now() + 12000;
          while (Date.now() < deadline) {
            const blobs = await this._pollShutterEventsRaw().catch(() => []);
            if (blobs.length > 0) {
              return { blob: blobs[0], label: this.label };
            }
            await delay(120);
          }

          throw new Error("Timed out waiting for JPEG from Canon camera.");
        });
      } finally {
        this._capturing = false;
      }
    }

    getStatus() {
      const cameras = this.connected
        ? [
            {
              model: this.model || "Canon EOS",
              port: "webusb",
              label: this.label || "Canon USB",
              transport: "webusb",
              tethered: this._tetherRunning,
            },
          ]
        : [];
      return {
        gphoto2_installed: false,
        webusb_supported: CanonWebUsbController.isSupported(),
        webusb_connected: this.connected,
        connected: this.connected,
        cameras,
        tether_running: this._tetherRunning,
        tether_ports: this._tetherRunning && this.connected ? ["webusb"] : [],
        live_running: this._liveRunning,
        shutter_watch_active: this._liveRunning || this._tetherRunning,
        hint: this.connected
          ? `${this.label} connected via browser USB. Press camera shutter or Take photo.`
          : "Connect Canon M50 or 77D over USB, or switch to Webcam / Watch folder / Drag & drop.",
      };
    }

    async disconnect() {
      this._liveRunning = false;
      this._tetherRunning = false;
      if (this._liveTimer) {
        clearTimeout(this._liveTimer);
        this._liveTimer = null;
      }
      if (this._tetherTimer) {
        clearTimeout(this._tetherTimer);
        this._tetherTimer = null;
      }
      if (this._disconnectHandler && CanonWebUsbController.isSupported()) {
        navigator.usb.removeEventListener("disconnect", this._disconnectHandler);
        this._disconnectHandler = null;
      }
      const dev = this.device;
      this.connected = false;
      this.device = null;
      if (!dev) return;
      try {
        await this._enqueue(async () => {
          await this._setEosPropRaw(EOS_PROP.LIVEVIEW_OUTPUT, EOS_LV_OUT.OFF).catch(
            () => {}
          );
          await this._ptpRaw(PTP_OP.CLOSE_SESSION).catch(() => {});
        });
      } catch {
        // ignore cleanup errors
      }
      try {
        await dev.releaseInterface(this.ifaceNumber);
      } catch {
        // ignore
      }
      try {
        await dev.close();
      } catch {
        // ignore
      }
      this.epIn = null;
      this.epOut = null;
    }
  }

  const exported = {
    CANON_VID,
    PTP_TYPE,
    PTP_RESP,
    PTP_OP,
    EOS_PROP,
    EOS_EVENT,
    shortCameraLabel,
    buildContainer,
    parseContainer,
    parseDeviceInfo,
    parseEosEvents,
    parseObjectInfo,
    isJpegBytes,
    formatClaimError,
    CanonWebUsbController,
    isSupported: CanonWebUsbController.isSupported,
  };

  if (typeof window !== "undefined") {
    window.CanonWebUSB = exported;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})();
