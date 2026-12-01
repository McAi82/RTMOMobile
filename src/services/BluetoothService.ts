// rtmo-mobile/src/services/BluetoothService.ts
import { Platform, PermissionsAndroid, Alert, Linking } from "react-native";
import { BLEPrinter } from "react-native-earl-thermal-printer";
import { buildTicketUrl, PUBLIC_WEB_URL } from "../config/env";
import type { TicketViolation } from "../types/api";

export interface PrintTicketData {
  ticket_number: string;
  violator_name: string;
  plate_number: string;
  violations: Array<{
    name?: string;
    violation_name?: string;
    fine_amount?: number;
    fine?: number;
    violation_type?: { violation_name?: string };
  }>;
  total_fine: number;
  location: string;
  date: string;
  enforcer_name: string;
  status?: string;
}

class BluetoothService {
  private isConnected = false;
  private connectedDevice: any = null;
  private devices: any[] = [];
  private scanning = false;
  private initialized = false;
  private paperWidth = 32;
  private publicBaseUrl = PUBLIC_WEB_URL;

  setPaperWidth(width: number): void {
    this.paperWidth = width;
  }

  setPublicBaseUrl(url: string): void {
    this.publicBaseUrl = url;
  }

  private _sanitizeForPrint(text: unknown): string {
    return String(text)
      .replace(/[\u00A0\u2000-\u200F\u2028\u2029\u202F\u205F\u3000]/g, " ")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, "-")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x00-\x7E\n]/g, "");
  }

  private _padRight(str: unknown, width: number): string {
    const s = String(str);
    if (s.length >= width) return s.slice(0, width);
    return s + " ".repeat(width - s.length);
  }

  private _padLeft(str: unknown, width: number): string {
    const s = String(str);
    if (s.length >= width) return s.slice(0, width);
    return " ".repeat(width - s.length) + s;
  }

  private _center(str: unknown, width: number): string {
    const s = String(str);
    if (s.length >= width) return s.slice(0, width);
    const totalPad = width - s.length;
    const left = Math.floor(totalPad / 2);
    const right = totalPad - left;
    return " ".repeat(left) + s + " ".repeat(right);
  }

  private _divider(char = "-"): string {
    return char.repeat(this.paperWidth);
  }

  private _labelValueLine(label: string, value: unknown): string {
    const valueStr = String(value);
    const maxLabelWidth = this.paperWidth - valueStr.length - 1;
    if (label.length <= maxLabelWidth) {
      const spaces = this.paperWidth - label.length - valueStr.length;
      return `${label}${" ".repeat(Math.max(spaces, 1))}${valueStr}\n`;
    }
    return `${label}\n${this._padLeft(valueStr, this.paperWidth)}\n`;
  }

  private _wrapText(text: unknown, indent = 0): string {
    const width = this.paperWidth - indent;
    const words = String(text).split(" ");
    const lines: string[] = [];
    let current = "";

    words.forEach((word) => {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length > width) {
        if (current) lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    });
    if (current) lines.push(current);

    const pad = " ".repeat(indent);
    return lines.map((l) => pad + l).join("\n") + "\n";
  }

  private _formatCurrency(amount: number): string {
    const num = Number(amount) || 0;
    const formatted = num.toLocaleString("en-PH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return `P${formatted}`;
  }

  private _formatDate(dateInput: string | Date): string {
    const d =
      dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    if (isNaN(d.getTime())) return this._sanitizeForPrint(dateInput);

    const pad = (n: number) => String(n).padStart(2, "0");
    let hours = d.getHours();
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours === 0 ? 12 : hours;

    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}, ${pad(hours)}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${ampm}`;
  }

  private _delay(ms = 150): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async requestPermissions(): Promise<boolean> {
    if (Platform.OS !== "android") return true;
    try {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);
      const allGranted = Object.values(granted).every(
        (v) => v === PermissionsAndroid.RESULTS.GRANTED,
      );
      if (!allGranted) {
        Alert.alert(
          "Permission Denied",
          "Bluetooth permissions are required to print",
        );
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async init(): Promise<boolean> {
    try {
      const hasPermission = await this.requestPermissions();
      if (!hasPermission) return false;
      await BLEPrinter.init();
      this.initialized = true;
      return true;
    } catch (error: any) {
      const message = String(error?.message || error || "");
      const isDisabled = /disabled|turned off|not enabled/i.test(message);

      // 🔧 Only log unexpected errors — skip the noisy "Bluetooth is off" case
      if (!isDisabled) {
        console.error("Bluetooth init error:", error);
      }

      if (isDisabled) {
        Alert.alert(
          "Bluetooth is Off",
          "Please turn on Bluetooth in your device settings, then try again.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Open Settings",
              onPress: () => Linking.openSettings(),
            },
          ],
        );
      } else {
        Alert.alert(
          "Bluetooth Error",
          message || "Failed to initialize Bluetooth. Please try again.",
        );
      }

      return false;
    }
  }

  async scanDevices(): Promise<any[]> {
    try {
      this.scanning = true;
      const devices = await BLEPrinter.getDeviceList();
      this.devices = (devices || []).map((device: any) => ({
        ...device,
        name: device.device_name || device.name || "Unknown Device",
        address: device.inner_mac_address || device.address || "N/A",
      }));
      return this.devices;
    } catch (error: any) {
      const message = String(error?.message || error || "");
      const isDisabled = /disabled|turned off|not enabled/i.test(message);

      if (!isDisabled) {
        console.error("Bluetooth scan error:", error);
      }

      Alert.alert(
        isDisabled ? "Bluetooth is Off" : "Scan Failed",
        isDisabled
          ? "Turn on Bluetooth and try again."
          : message || "Could not scan for Bluetooth devices.",
      );
      return [];
    } finally {
      this.scanning = false;
    }
  }

  async connectDevice(innerMacAddress: string): Promise<boolean> {
    try {
      const connected = await BLEPrinter.connectPrinter(innerMacAddress);
      this.isConnected = true;
      this.connectedDevice = connected;
      return true;
    } catch (error: any) {
      const message = String(error?.message || error || "");
      const isDisabled = /disabled|turned off|not enabled/i.test(message);

      if (!isDisabled) {
        console.error("Bluetooth connect error:", error);
      }

      this.isConnected = false;
      this.connectedDevice = null;
      Alert.alert(
        isDisabled ? "Bluetooth is Off" : "Connection Failed",
        isDisabled
          ? "Turn on Bluetooth and try again."
          : message ||
          "Could not connect to the printer. Make sure it's powered on and nearby.",
      );
      return false;
    }
  }
  
  async disconnectDevice(): Promise<boolean> {
    try {
      await BLEPrinter.closeConn();
      this.isConnected = false;
      this.connectedDevice = null;
      return true;
    } catch {
      return false;
    }
  }

  async getPairedDevices(): Promise<any[]> {
    return this.scanDevices();
  }

  private _generateTicketLink(ticketNumber: string): string {
    return buildTicketUrl(ticketNumber);
  }

  async printQRCode(
    ticketNumber: string,
    options: { size?: number; cut?: boolean } = {},
  ): Promise<boolean> {
    if (!this.isConnected) {
      Alert.alert("Not Connected", "Please connect to a printer first");
      return false;
    }

    try {
      const { size = 250, cut = false } = options;
      const qrUrl = this._generateTicketLink(ticketNumber);
      await BLEPrinter.printQrCode(qrUrl, size);
      await this._delay();
      await BLEPrinter.printText("\n");
      await BLEPrinter.printText(this._center("Scan to view ticket online"));
      await BLEPrinter.printText("\n");
      await this._delay();
      if (cut)
        await BLEPrinter.printText("\n\n", { tailingLine: 2, cut: true });
      return true;
    } catch (error: any) {
      Alert.alert("Print Error", "Failed to print QR Code: " + error.message);
      return false;
    }
  }

  async printTicket(ticketData: PrintTicketData): Promise<boolean> {
    if (!this.isConnected) {
      Alert.alert("Not Connected", "Please connect to a printer first");
      return false;
    }

    try {
      const {
        ticket_number,
        violator_name,
        plate_number,
        violations,
        total_fine,
        location,
        date,
        enforcer_name,
        status = "ISSUED",
      } = ticketData;

      let receipt = "";
      receipt += `\n${this._divider("=")}\n`;
      receipt += `${this._center("RTMO TRAFFIC SYSTEM")}\n`;
      receipt += `${this._center("Traffic Enforcement Unit")}\n`;
      receipt += `${this._center("Opol Mis. Or.")}\n`;
      receipt += `${this._divider("=")}\n\n`;

      receipt += this._labelValueLine("Ticket #:", ticket_number || "N/A");
      receipt += this._labelValueLine("Status:", status);
      receipt += this._labelValueLine("Date:", this._formatDate(date));
      receipt += "\n";

      receipt += `${this._divider()}\nVIOLATOR INFORMATION\n${this._divider()}\n`;
      receipt += this._labelValueLine("Name:", violator_name || "Unknown");
      receipt += this._labelValueLine("Plate:", plate_number || "N/A");
      receipt += this._labelValueLine("Location:", location || "N/A");
      receipt += "\n";

      receipt += `${this._divider()}\nVIOLATIONS\n${this._divider()}\n`;

      if (violations && violations.length > 0) {
        violations.forEach((violation, i) => {
          let name = "Unknown";
          if (violation.violation_type?.violation_name) {
            name = violation.violation_type.violation_name;
          } else if (violation.violation_name) {
            name = violation.violation_name;
          } else if (violation.name) {
            name = violation.name;
          }
          const fine = violation.fine_amount || violation.fine || 0;
          receipt += this._wrapText(`${i + 1}. ${name}`);
          receipt += this._labelValueLine(
            "   Fine:",
            this._formatCurrency(fine),
          );
        });
      } else {
        receipt += "   No violations listed\n";
      }

      receipt += "\n";
      receipt += `${this._divider()}\n`;
      receipt += this._labelValueLine(
        "TOTAL FINE:",
        this._formatCurrency(total_fine),
      );
      receipt += `${this._divider()}\n\n`;

      receipt += `${this._divider()}\nISSUED BY\n${this._divider()}\n`;
      receipt += this._labelValueLine("Enforcer:", enforcer_name || "Unknown");
      receipt += this._labelValueLine("Signature:", "___________________");
      receipt += "\n";

      const publicLink = this._generateTicketLink(ticket_number);
      receipt += `${this._divider()}\nSCAN QR TO VIEW ONLINE\n${this._divider()}\n`;
      receipt += this._wrapText(publicLink, 2);
      receipt += "\n";

      let footer = "";
      footer += `${this._divider("=")}\n`;
      footer += `${this._center("This is an official ticket")}\n`;
      footer += `${this._center("Thank you for your cooperation")}\n`;
      footer += `${this._divider("=")}\n\n`;

      await BLEPrinter.printText(this._sanitizeForPrint(receipt));
      await this._delay();
      await BLEPrinter.printText(this._sanitizeForPrint(footer));
      await this._delay();

      await this.printQRCode(ticket_number, { size: 250, cut: true });
      return true;
    } catch (error: any) {
      Alert.alert("Print Error", "Failed to print ticket: " + error.message);
      return false;
    }
  }

  async printText(
    text: string,
    options: { cut?: boolean; tailingLine?: number } = {},
  ): Promise<boolean> {
    if (!this.isConnected) {
      Alert.alert("Not Connected", "Please connect to a printer first");
      return false;
    }
    try {
      const { cut = true, tailingLine = 2 } = options;
      await BLEPrinter.printText(this._sanitizeForPrint(text) + "\n", {
        tailingLine,
        cut,
      });
      return true;
    } catch {
      return false;
    }
  }

  async printSample(): Promise<boolean> {
    if (!this.isConnected) {
      Alert.alert("Not Connected", "Please connect to a printer first");
      return false;
    }
    try {
      let sample = "";
      sample += `${this._divider("=")}\n`;
      sample += `${this._center("RTMO PRINTER TEST")}\n`;
      sample += `${this._divider("=")}\n`;
      sample += this._labelValueLine("Printer Model:", "Thermal");
      sample += this._labelValueLine("Status:", "Working");
      sample += `${this._divider("=")}\n`;
      sample += `Test completed successfully\n`;
      sample += `Date: ${this._formatDate(new Date())}\n`;
      sample += `${this._divider("=")}\n`;

      await BLEPrinter.printText(this._sanitizeForPrint(sample), {
        tailingLine: 2,
        cut: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  isPrinterConnected(): boolean {
    return this.isConnected;
  }

  getConnectedDevice(): any {
    return this.connectedDevice;
  }

  isScanning(): boolean {
    return this.scanning;
  }

  getDevices(): any[] {
    return this.devices;
  }
}

export default new BluetoothService();
