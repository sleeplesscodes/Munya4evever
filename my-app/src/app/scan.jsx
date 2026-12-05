// app/scan.jsx — LiDAR floorplan scan page (Expo Router page, or use as any screen).
// Expo Go can't read LiDAR (ARKit depth/mesh isn't in its prebuilt binary), so by default this runs a
// simulator driven by the real camera feed + real gyro heading. If a native "LidarScanner" Expo module
// is installed (dev build), it takes over using the same snapshot shape. Contract at the bottom.
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { DeviceMotion } from 'expo-sensors';
import { requireOptionalNativeModule } from 'expo-modules-core';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

const Native = requireOptionalNativeModule('LidarScanner'); // null in Expo Go
const C = { holo: '#38F2FF', warn: '#FFB020', ok: '#4ADE80', bad: '#FF5C5C', panel: 'rgba(8,16,30,0.86)' };
const TOP = 62, BOTTOM = 34, SHEET_H = 400; // iPhone Pro Max safe-area insets
const HFOV = 50, BINS = 36, TARGET_MM = 10;
const YAW_SIGN = 1; // flip to -1 if the hologram slides the wrong way when you pan
const ROOM = { a: 3.4, b: 2.6 }; // simulated room half-extents (m)
const DOORS = [
  { id: 'D1', bearing: 25, label: 'Hallway' },
  { id: 'D2', bearing: 140, label: 'Kitchen' },
  { id: 'D3', bearing: 265, label: 'Bedroom' },
];

const rad = (d) => (d * Math.PI) / 180;
const wrap = (d) => ((d + 540) % 360) - 180;
const rangeAt = (deg) =>
  Math.min(ROOM.a / Math.max(Math.abs(Math.cos(rad(deg))), 1e-3), ROOM.b / Math.max(Math.abs(Math.sin(rad(deg))), 1e-3));
const pol = (c, r, deg) => [c + r * Math.sin(rad(deg)), c - r * Math.cos(rad(deg))];
const blank = () => ({
  heading: 0,
  bins: Array(BINS).fill(0),
  doors: DOORS.map((d) => ({ ...d, progress: 0 })),
  stats: { errMm: 12, rangeM: 2.5, conf: 80, speed: 0, tracking: 'Normal' },
});

// Snapshot: { heading, bins[36] (1 = 10° sector seen), doors[{id,label,bearing,progress 0..1}], stats }
function useScanner() {
  const [snap, setSnap] = useState(blank);
  const ref = useRef(null);
  const S = (ref.current ??= { ...blank(), last: 0 });

  useEffect(() => {
    if (Native) {
      const sub = Native.addListener('onScan', setSnap);
      Native.start();
      return () => { sub.remove(); Native.stop(); };
    }
    DeviceMotion.setUpdateInterval(50);
    const sub = DeviceMotion.addListener(({ rotationRate: r, accelerationIncludingGravity: a }) => {
      if (!r || !a) return;
      const now = Date.now(), dt = Math.min((now - (S.last || now)) / 1000, 0.2);
      S.last = now;
      // Yaw = gyro vector projected on the gravity axis, so it still works with the phone held upright.
      const speed = Math.hypot(r.alpha, r.beta, r.gamma); // deg/s
      const yaw = (YAW_SIGN * (r.beta * a.x + r.gamma * a.y + r.alpha * a.z)) / (Math.hypot(a.x, a.y, a.z) || 1);
      S.heading = (S.heading + yaw * dt + 360) % 360;
      const slow = speed < 60, range = rangeAt(S.heading);
      S.bins.forEach((_, i) => { if (slow && Math.abs(wrap(i * 10 + 5 - S.heading)) <= HFOV / 2) S.bins[i] = 1; });
      S.doors.forEach((d) => { if (slow && Math.abs(wrap(d.bearing - S.heading)) < 12) d.progress = Math.min(1, d.progress + dt / 1.2); });
      // Simulated error model: depth noise grows with range, blur/drift grows with motion. Placeholder constants.
      const st = S.stats;
      st.errMm += (4 + 2.2 * range + 0.05 * speed - st.errMm) * 0.1;
      Object.assign(st, { rangeM: range, speed, conf: Math.max(20, 99 - 12 * range - 0.3 * speed), tracking: speed > 90 ? 'Limited, moving too fast' : 'Normal' });
      setSnap({ heading: S.heading, bins: [...S.bins], doors: S.doors.map((d) => ({ ...d })), stats: { ...st } });
    });
    return () => sub.remove();
  }, []);

  const reset = () => (Native ? Native.reset() : (S.bins.fill(0), S.doors.forEach((d) => (d.progress = 0))));
  return { snap, reset, live: !!Native };
}

// Hologram: door portals projected from bearing → screen x; edge hints for unscanned doors off-screen.
function Hologram({ snap, W, H }) {
  const pulse = useRef(new Animated.Value(0.35)).current;
  const sweep = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 650, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.35, duration: 650, useNativeDriver: true }),
    ]));
    const b = Animated.loop(Animated.timing(sweep, { toValue: 1, duration: 2800, easing: Easing.linear, useNativeDriver: true }));
    a.start(); b.start();
    return () => { a.stop(); b.stop(); };
  }, []);
  const PW = W * 0.26;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View style={[ui.sweep, { transform: [{ translateY: sweep.interpolate({ inputRange: [0, 1], outputRange: [0, H] }) }] }]} />
      {snap.doors.map((d) => {
        const delta = wrap(d.bearing - snap.heading), done = d.progress >= 1, col = done ? C.ok : C.warn;
        if (Math.abs(delta) < HFOV / 2 + 6) {
          const x = W / 2 + (Math.tan(rad(delta)) / Math.tan(rad(HFOV / 2))) * (W / 2);
          return (
            <Animated.View key={d.id} style={[ui.portal, { left: x - PW / 2, top: H * 0.2, width: PW, height: H * 0.44, borderColor: col, backgroundColor: col + '22', shadowColor: col, opacity: done ? 0.95 : pulse }]}>
              <Text style={[ui.tag, { color: col }]}>{d.label} door</Text>
              <View>
                <View style={ui.track}><View style={{ height: 3, width: `${d.progress * 100}%`, backgroundColor: col }} /></View>
                <Text style={[ui.tag, { color: col }]}>{done ? 'Mapped' : 'Not scanned'}</Text>
              </View>
            </Animated.View>
          );
        }
        if (done) return null;
        const n = Math.round(Math.abs(delta));
        return (
          <View key={d.id} style={[ui.edge, delta > 0 ? { right: 10 } : { left: 10 }, { top: H * 0.4 }]}>
            <Text style={[ui.tag, { color: C.warn }]}>{delta > 0 ? `${d.label} door, ${n}° right ›` : `‹ ${d.label} door, ${n}° left`}</Text>
          </View>
        );
      })}
    </View>
  );
}

// Floorplan: room outline, door positions on the walls, ring of scanned (green) / missing (amber) sectors.
function MiniMap({ snap }) {
  const M = 116, c = M / 2, s = 30 / ROOM.a;
  return (
    <View style={[ui.pill, { padding: 0, alignItems: 'center', paddingBottom: 4 }]}>
      <Svg width={M} height={M}>
        <Rect x={c - ROOM.b * s} y={c - ROOM.a * s} width={ROOM.b * 2 * s} height={ROOM.a * 2 * s} fill="none" stroke={C.holo} strokeOpacity={0.6} />
        <Path d={`M${c} ${c}L${pol(c, 40, snap.heading - HFOV / 2)}A40 40 0 0 1 ${pol(c, 40, snap.heading + HFOV / 2)}Z`} fill={C.holo} fillOpacity={0.25} />
        {snap.bins.map((v, i) => (
          <Path key={i} d={`M${pol(c, 52, i * 10 + 0.5)}A52 52 0 0 1 ${pol(c, 52, i * 10 + 9.5)}`} stroke={v ? C.ok : C.warn} strokeOpacity={v ? 0.9 : 0.4} strokeWidth={5} fill="none" />
        ))}
        {snap.doors.map((d) => {
          const [x, y] = pol(c, rangeAt(d.bearing) * s, d.bearing);
          return <Circle key={d.id} cx={x} cy={y} r={4} fill={d.progress >= 1 ? C.ok : C.warn} />;
        })}
        <Circle cx={c} cy={c} r={2.5} fill="#fff" />
      </Svg>
      <Text style={ui.tag}>Floorplan</Text>
    </View>
  );
}

const Row = ({ k, v, c = '#fff' }) => (
  <View style={ui.row}><Text style={ui.k}>{k}</Text><Text style={[ui.v, { color: c }]}>{v}</Text></View>
);

export default function ScanScreen() {
  const { width: W, height: H } = useWindowDimensions();
  const [perm, askPerm] = useCameraPermissions();
  const { snap, reset, live } = useScanner();
  const [open, setOpen] = useState(false);
  const sheet = useRef(new Animated.Value(0)).current;

  if (!perm) return <View style={ui.root} />;
  if (!perm.granted) {
    return (
      <View style={[ui.root, ui.center]}>
        <Text style={ui.msg}>Camera access is needed to scan the house.</Text>
        <Pressable style={ui.btn} onPress={askPerm}><Text style={ui.btnT}>Allow camera</Text></Pressable>
      </View>
    );
  }

  const { stats: st, bins, doors } = snap;
  const cov = Math.round((100 * bins.reduce((n, b) => n + b, 0)) / BINS);
  const mapped = doors.filter((d) => d.progress >= 1).length;
  const ec = st.errMm <= TARGET_MM ? C.ok : st.errMm <= 15 ? C.warn : C.bad;
  const tip = st.errMm <= TARGET_MM ? 'On target. Hold this pace.'
    : st.speed > 40 ? 'Slow down: motion is inflating the error.'
    : st.rangeM > 2.5 ? 'Move closer: error grows with distance.' : 'Keep sweeping to refine.';
  const toggle = () => {
    Animated.timing(sheet, { toValue: open ? 0 : 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    setOpen(!open);
  };

  return (
    <View style={ui.root}>
      <CameraView style={StyleSheet.absoluteFill} facing="back" />
      <Hologram snap={snap} W={W} H={H} />

      <View style={ui.hud} pointerEvents="none">
        <View style={{ maxWidth: W - 160, gap: 6 }}>
          <View style={ui.pill}><Text style={ui.tag}>{live ? 'LiDAR live' : 'Simulated mode (no LiDAR in Expo Go)'}</Text></View>
          <View style={ui.pill}><Text style={ui.tag}>Coverage {cov}%</Text><Text style={ui.tag}>Doors {mapped} of {doors.length}</Text></View>
        </View>
        <MiniMap snap={snap} />
      </View>

      <Animated.View style={[ui.sheet, { transform: [{ translateY: sheet.interpolate({ inputRange: [0, 1], outputRange: [SHEET_H, 0] }) }] }]}>
        <View style={ui.row}>
          <Text style={ui.h}>Accuracy</Text>
          <Text style={[ui.badge, { color: live ? C.ok : C.warn, borderColor: live ? C.ok : C.warn }]}>{live ? 'LiDAR' : 'Simulated'}</Text>
        </View>
        <Row k="Estimated error (goal under 10 mm)" v={`${st.errMm.toFixed(1)} mm`} c={ec} />
        <View style={ui.bar}>
          <View style={[ui.barFill, { width: `${Math.min(st.errMm / 30, 1) * 100}%`, backgroundColor: ec }]} />
          <View style={ui.target} />
        </View>
        <Row k="Distance to surface" v={`${st.rangeM.toFixed(2)} m`} />
        <Row k="Depth confidence" v={`${Math.round(st.conf)}%`} />
        <Row k="Motion" v={`${Math.round(st.speed)}°/s`} />
        <Row k="Coverage" v={`${cov}%`} />
        <Row k="Doors mapped" v={`${mapped} of ${doors.length}`} />
        <Row k="Tracking" v={st.tracking} c={st.tracking.startsWith('Limited') ? C.warn : C.ok} />
        <Text style={ui.tip}>{tip}</Text>
      </Animated.View>

      <View style={ui.dock}>
        <Pressable style={ui.btn} onPress={toggle}><Text style={ui.btnT}>{open ? 'Hide accuracy' : 'Accuracy'}</Text></Pressable>
        <Pressable style={ui.btn} onPress={reset}><Text style={ui.btnT}>Restart scan</Text></Pressable>
      </View>
    </View>
  );
}

const ui = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center', gap: 14 },
  msg: { color: '#fff', fontSize: 16 },
  hud: { position: 'absolute', top: TOP, left: 16, right: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  pill: { alignSelf: 'flex-start', backgroundColor: C.panel, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderColor: C.holo + '55' },
  tag: { color: C.holo, fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
  sweep: { position: 'absolute', left: 0, right: 0, height: 2, backgroundColor: C.holo, opacity: 0.3, shadowColor: C.holo, shadowOpacity: 1, shadowRadius: 10, shadowOffset: { width: 0, height: 0 } },
  portal: { position: 'absolute', borderWidth: 2, borderRadius: 8, padding: 6, justifyContent: 'space-between', shadowOpacity: 0.9, shadowRadius: 14, shadowOffset: { width: 0, height: 0 } },
  track: { height: 3, backgroundColor: '#ffffff33', marginBottom: 4 },
  edge: { position: 'absolute', backgroundColor: C.panel, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, borderWidth: 1, borderColor: C.warn },
  dock: { position: 'absolute', bottom: BOTTOM, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 12 },
  btn: { backgroundColor: C.panel, borderColor: C.holo, borderWidth: 1, borderRadius: 22, paddingHorizontal: 22, paddingVertical: 12 },
  btnT: { color: C.holo, fontSize: 14, fontWeight: '700' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, height: SHEET_H, backgroundColor: C.panel, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 20, paddingBottom: BOTTOM + 64, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  h: { color: '#fff', fontSize: 17, fontWeight: '700' },
  badge: { fontSize: 11, fontWeight: '600', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  k: { color: '#9FB3C8', fontSize: 13 },
  v: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  bar: { height: 8, borderRadius: 4, backgroundColor: '#ffffff22', marginBottom: 4 },
  barFill: { height: 8, borderRadius: 4 },
  target: { position: 'absolute', left: '33.3%', top: -3, width: 2, height: 14, backgroundColor: '#fff' }, // 10 mm on a 0–30 mm bar
  tip: { color: C.holo, fontSize: 12, marginTop: 6 },
});

/* Native contract (dev build / EAS only, not Expo Go): Expo module "LidarScanner"
   start(), stop(), reset(); emits "onScan" (~20 Hz) with the snapshot shape above.
   iOS: ARWorldTrackingConfiguration with sceneReconstruction = .meshWithClassification and .sceneDepth.
   doors  = ARMeshClassification.door faces clustered into anchors (bearing from the start pose, progress = coverage of the door's surface)
   bins   = 10° sectors of the mesh seen so far
   stats  = errMm (only meaningful if calibrated against a laser-measured reference), rangeM, conf (ARDepthData.confidenceMap),
            speed (deg/s), tracking (ARCamera.trackingState) */
