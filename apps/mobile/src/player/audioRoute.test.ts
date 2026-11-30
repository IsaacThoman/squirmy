import { describe, expect, it } from 'vitest';
import { audioRoute } from './audioRoute';

const every = () => true;
const route = (type: string, name: string, hasSymbol: (name: string) => boolean = every) =>
  audioRoute([{ type, name }], hasSymbol)?.icon;

describe('audioRoute', () => {
  it('is null while the sound plays on the phone itself', () => {
    expect(audioRoute([{ type: 'Speaker', name: 'Speaker' }], every)).toBeNull();
    expect(audioRoute([{ type: 'Receiver', name: 'Receiver' }], every)).toBeNull();
    expect(audioRoute([], every)).toBeNull();
    expect(audioRoute(undefined, every)).toBeNull();
  });

  it('tells AirPods apart by the model in their name', () => {
    expect(route('BluetoothA2DPOutput', 'Isa’s AirPods Pro')).toBe('airpods.pro');
    expect(route('BluetoothA2DPOutput', 'AirPods Max')).toBe('airpods.max');
    expect(route('BluetoothA2DPOutput', 'Isa’s AirPods 4')).toBe('airpods.gen4');
    expect(route('BluetoothA2DPOutput', 'AirPods (3rd generation)')).toBe('airpods.gen3');
    expect(route('BluetoothA2DPOutput', 'Isa’s AirPods')).toBe('airpods');
    expect(audioRoute([{ type: 'BluetoothA2DPOutput', name: 'Isa’s AirPods Pro' }], every)).toEqual({ icon: 'airpods.pro', name: 'Isa’s AirPods Pro' });
  });

  it('shows Beats by model', () => {
    expect(route('BluetoothA2DPOutput', 'Powerbeats Pro')).toBe('beats.powerbeats.pro');
    expect(route('BluetoothA2DPOutput', 'Beats Studio Buds')).toBe('beats.studiobuds');
    expect(route('BluetoothA2DPOutput', 'Beats Solo 4')).toBe('beats.headphones');
    expect(route('BluetoothA2DPOutput', 'Beats Pill')).toBe('beats.pill');
  });

  it('guesses other Bluetooth devices from their names, and calls the rest headphones', () => {
    expect(route('BluetoothA2DPOutput', 'WH-1000XM5')).toBe('headphones');
    expect(route('BluetoothA2DPOutput', 'JBL Flip 6')).toBe('hifispeaker.fill');
    expect(route('BluetoothA2DPOutput', 'My Car')).toBe('car.fill');
    expect(route('BluetoothHFP', 'Toyota Corolla')).toBe('car.fill');
    expect(route('BluetoothA2DPOutput', 'XYZ-123')).toBe('headphones');
  });

  it('uses the port type for CarPlay, wired headphones and displays', () => {
    expect(route('CarAudio', 'Isa’s Speaker Car')).toBe('car.fill');
    expect(route('Headphones', 'Headphones')).toBe('headphones');
    expect(route('USBAudio', 'EarPods')).toBe('earpods');
    expect(route('HDMI', 'HDMI')).toBe('tv');
    expect(route('USBAudio', 'Focusrite')).toBe('hifispeaker.fill');
  });

  it('shows what an AirPlay device is when its name says, and AirPlay otherwise', () => {
    expect(route('AirPlay', 'Kitchen HomePod mini')).toBe('homepodmini.fill');
    expect(route('AirPlay', 'Living Room Apple TV')).toBe('appletv.fill');
    expect(route('AirPlay', 'Kitchen')).toBe('airplay.audio');
  });

  it('skips the speaker in a route that also has another output', () => {
    expect(audioRoute([{ type: 'Speaker', name: 'Speaker' }, { type: 'AirPlay', name: 'Kitchen' }], every)?.name).toBe('Kitchen');
  });

  it('falls back to symbols an older iOS has', () => {
    const old = (name: string) => !['airpods.gen4', 'airpods.gen3', 'airplay.audio', 'beats.studiobuds'].includes(name);
    expect(route('BluetoothA2DPOutput', 'AirPods 4', old)).toBe('airpods');
    expect(route('AirPlay', 'Kitchen', old)).toBe('airplayaudio');
    expect(route('BluetoothA2DPOutput', 'Beats Studio Buds', old)).toBe('headphones');
    // A system with none of a list's newer symbols: the one every supported iOS has.
    expect(route('BluetoothA2DPOutput', 'Isa’s AirPods Pro', () => false)).toBe('airpodspro');
  });

  it('counts an Apple TV’s television as its own, and names AirPlay or Bluetooth', () => {
    const every = () => true;
    expect(audioRoute([{ type: 'HDMI', name: 'LG TV' }], every, true)).toBeNull();
    expect(audioRoute([{ type: 'Speaker', name: 'Living Room' }], every, true)).toBeNull();
    expect(audioRoute([{ type: 'LineOut', name: 'Living Room' }], every, true)).toBeNull();
    expect(audioRoute([{ type: 'BluetoothA2DPOutput', name: 'Isa’s AirPods Pro' }], every, true)).toEqual({ icon: 'airpods.pro', name: 'Isa’s AirPods Pro' });
    expect(audioRoute([{ type: 'AirPlay', name: 'Kitchen HomePod mini' }], every, true)?.name).toBe('Kitchen HomePod mini');
  });
});
