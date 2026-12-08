// Real BLE iBeacon scanning (react-native-ble-plx, Android). Virtual demo beacons are emitted by the
// navigation session in Demo Mode and are marked source="demo" — never mixed with real scans.
import { PermissionsAndroid, Platform } from 'react-native';
import { BeaconTracker, type BeaconEvent, parseIBeacon } from '../beacons/ibeacon';
import { app } from '../state/app';
import type { BeaconProps, Feature } from '../types';

type BleModule = typeof import('react-native-ble-plx');
let ble: BleModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ble = require('react-native-ble-plx') as BleModule;
} catch {
  ble = null;
}

class BeaconScanner {
  private manager: InstanceType<BleModule['BleManager']> | null = null;
  private tracker: BeaconTracker | null = null;
  private listeners = new Set<(e: BeaconEvent) => void>();

  onEvent(cb: (e: BeaconEvent) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit(e: BeaconEvent) {
    app().set({ lastBeacon: { ...e, at: Date.now() } });
    for (const l of this.listeners) l(e);
  }

  setRegistry(beacons: Feature<BeaconProps>[]) {
    if (!this.tracker) this.tracker = new BeaconTracker(beacons);
    else this.tracker.setRegistry(beacons);
  }

  get trackerInstance() {
    return this.tracker;
  }

  private async permissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    const perms =
      Number(Platform.Version) >= 31
        ? [PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN, PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT, PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION]
        : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
    const res = await PermissionsAndroid.requestMultiple(perms);
    return perms.every((p) => res[p] === PermissionsAndroid.RESULTS.GRANTED);
  }

  async start(): Promise<'scanning' | 'unavailable' | 'denied' | 'off'> {
    // iOS hides iBeacon advertisements from CoreBluetooth (they are only visible to CoreLocation
    // ranging, which needs a separate native module), and browsers have no background BLE scan.
    // We do not ask for Bluetooth permission there: navigation simply continues on GPS.
    if (Platform.OS === 'ios' || Platform.OS === 'web') {
      app().set({ bleStatus: 'unavailable' });
      return 'unavailable';
    }
    if (!ble || !this.tracker) {
      app().set({ bleStatus: 'unavailable' });
      return 'unavailable';
    }
    try {
      if (!this.manager) this.manager = new ble.BleManager();
    } catch {
      app().set({ bleStatus: 'unavailable' });
      return 'unavailable';
    }
    if (!(await this.permissions())) {
      app().set({ bleStatus: 'denied' });
      return 'denied';
    }
    const state = await this.manager.state();
    if (state !== 'PoweredOn') {
      app().set({ bleStatus: 'off' });
      return 'off';
    }
    await this.manager.startDeviceScan(null, { allowDuplicates: true, scanMode: ble.ScanMode.LowLatency }, (error, device) => {
      if (error || !device) return;
      const frame = parseIBeacon(device.manufacturerData);
      if (!frame || device.rssi == null) return;
      const ev = this.tracker?.sighting(frame, device.rssi, 'ble');
      if (ev) this.emit(ev);
    });
    app().set({ bleStatus: 'scanning' });
    return 'scanning';
  }

  async stop() {
    try {
      await this.manager?.stopDeviceScan();
    } catch {
      // ignore
    }
    if (app().bleStatus === 'scanning') app().set({ bleStatus: 'off' });
  }
}

export const beaconScanner = new BeaconScanner();
