import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  AppStateStatus,
  Dimensions,
  Image,
  PermissionsAndroid,
  Platform,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Clipboard from '@react-native-clipboard/clipboard';
import {initWhisper, WhisperContext} from 'whisper.rn';

// Responsive scaling — grows slower than linear so tablets don't get double-sized UI
const { width: SCREEN_W } = Dimensions.get('window');
const ms = (size: number, factor = 0.45) =>
  size + (size * (SCREEN_W / 375) - size) * factor;

const MODEL_FILE = require('./assets/ggml-tiny-q5_1.bin');
const HISTORY_KEY = '@whisper_history';
const MAX_HISTORY = 50;
const STOP_TIMEOUT_MS = 6000;

// ── Palette ───────────────────────────────────────────────────────────────────
const C = {
  bg:          '#FAF7F2',
  surface:     '#FFFFFF',
  border:      '#EDE8E0',
  text:        '#1A1612',
  text2:       '#9B8E85',
  text3:       '#C5B9B0',
  accent:      '#C8502A',
  accentLight: '#F5EAE4',
  recordIdle:  '#C8502A',
  recordActive:'#B91C1C',
  chipBg:      '#F0EBE4',
  success:     '#3D8B5E',
};

const LANGUAGES = [
  {code: 'en', label: 'English'},
  {code: 'es', label: 'Spanish'},
  {code: 'fr', label: 'French'},
  {code: 'de', label: 'German'},
  {code: 'zh', label: 'Chinese'},
  {code: 'ja', label: 'Japanese'},
  {code: 'ko', label: 'Korean'},
  {code: 'pt', label: 'Portuguese'},
  {code: 'auto', label: 'Auto-detect'},
];

const WAVEFORM_BARS = 28;

type Status = 'idle' | 'loading' | 'ready' | 'recording' | 'stopping';

interface HistoryEntry {
  id: number;
  text: string;
  displayLanguage: string;
  timestamp: string;
  durationSec: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function wordCount(text: string) {
  const t = text.trim();
  return t === '' ? 0 : t.split(/\s+/).length;
}

// Split transcript into 2-sentence paragraph blocks for readability
function groupSentences(text: string): string[] {
  const sentences = text.trim().match(/[^.!?]+[.!?]+\s*/g) ?? [text];
  const groups: string[] = [];
  for (let i = 0; i < sentences.length; i += 2) {
    const g = [sentences[i], sentences[i + 1]].filter(Boolean).join('').trim();
    if (g) { groups.push(g); }
  }
  return groups.length ? groups : [text];
}

// Detect whisper hallucinations: bracketed tokens and repetitive word loops
const HALLUCINATION_RE = /^\s*(\[.*?\]|\(.*?\))\s*$/;
function isHallucination(text: string): boolean {
  const t = text.trim();
  if (!t) { return true; }
  if (HALLUCINATION_RE.test(t)) { return true; }
  const words = t.toLowerCase().split(/\s+/);
  if (words.length < 2) { return false; }
  const freq: Record<string, number> = {};
  for (const w of words) { freq[w] = (freq[w] ?? 0) + 1; }
  return Math.max(...Object.values(freq)) / words.length >= 0.7;
}

function formatTimer(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function msToTimestamp(milliseconds: number) {
  const s = Math.floor(milliseconds / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

// ── Waveform ──────────────────────────────────────────────────────────────────

function Waveform({active}: {active: boolean}) {
  const bars = useRef(
    Array.from({length: WAVEFORM_BARS}, () => new Animated.Value(0.06)),
  ).current;
  const running = useRef<Animated.CompositeAnimation[]>([]);

  useEffect(() => {
    running.current.forEach(a => a.stop());
    running.current = [];

    if (!active) {
      const settle = Animated.parallel(
        bars.map(b => Animated.timing(b, {toValue: 0.06, duration: 500, useNativeDriver: true})),
      );
      running.current = [settle];
      settle.start();
      return;
    }

    const mid = (WAVEFORM_BARS - 1) / 2;
    const anims = bars.map((b, i) => {
      const env   = 1 - (Math.abs(i - mid) / mid) * 0.45;
      const phase = (i / WAVEFORM_BARS) * Math.PI * 2;
      const speed = 110 + Math.random() * 120;
      return Animated.loop(
        Animated.sequence([
          Animated.timing(b, {
            toValue: (0.35 + Math.sin(phase) * 0.25 + Math.random() * 0.38) * env,
            duration: speed,
            useNativeDriver: true,
          }),
          Animated.timing(b, {
            toValue: (0.05 + Math.random() * 0.10) * env,
            duration: speed + Math.random() * 60,
            useNativeDriver: true,
          }),
        ]),
      );
    });
    running.current = anims;
    anims.forEach(a => a.start());
  }, [active, bars]);

  if (!active) {return null;}

  return (
    <View style={styles.waveform}>
      {bars.map((b, i) => (
        <Animated.View
          key={i}
          style={[styles.waveBar, {transform: [{scaleY: b}]}]}
        />
      ))}
    </View>
  );
}

// ── History Item ──────────────────────────────────────────────────────────────

function HistoryItem({
  entry,
  onCopy,
  onShare,
  onDelete,
}: {
  entry: HistoryEntry;
  onCopy: (t: string) => void;
  onShare: (t: string) => void;
  onDelete: (id: number) => void;
}) {
  const date = new Date(entry.timestamp);
  const timeStr = date.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
  const dateStr = date.toLocaleDateString([], {month: 'short', day: 'numeric'});
  const words = wordCount(entry.text);

  return (
    <View style={styles.historyCard}>
      <View style={styles.historyCardTop}>
        <View style={styles.historyCardTopContent}>
          <Text style={styles.historyDate}>{dateStr}  ·  {timeStr}</Text>
          <View style={styles.historyMetaRow}>
            <View style={styles.historyMetaPill}>
              <Text style={styles.historyMetaPillText}>{entry.displayLanguage}</Text>
            </View>
            <View style={styles.historyMetaPill}>
              <Text style={styles.historyMetaPillText}>{entry.durationSec}s</Text>
            </View>
            <View style={styles.historyMetaPill}>
              <Text style={styles.historyMetaPillText}>{words}w</Text>
            </View>
          </View>
        </View>
        <TouchableOpacity
          onPress={() =>
            Alert.alert('Delete', 'Remove this transcription?', [
              {text: 'Cancel', style: 'cancel'},
              {text: 'Delete', style: 'destructive', onPress: () => onDelete(entry.id)},
            ])
          }>
          <Text style={styles.deleteBtn}>✕</Text>
        </TouchableOpacity>
      </View>
      <Text style={styles.historyText} numberOfLines={3}>{entry.text}</Text>
      <View style={styles.historyActions}>
        <TouchableOpacity onPress={() => onCopy(entry.text)}>
          <Text style={styles.historyActionText}>Copy</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => onShare(entry.text)}>
          <Text style={styles.historyActionText}>Share</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

// ── Main App ──────────────────────────────────────────────────────────────────

export default function App() {
  const [status, setStatus]             = useState<Status>('idle');
  const [showHistory, setShowHistory]   = useState(false);
  const [language, setLanguage]         = useState('en');
  const [transcript, setTranscript]     = useState('');
  const [detectedLang, setDetectedLang] = useState('');
  const [segments, setSegments]         = useState<{t0: number; t1: number; text: string}[]>([]);
  const [history, setHistory]           = useState<HistoryEntry[]>([]);
  const [elapsedSec, setElapsedSec]     = useState(0);
  const [copied, setCopied]             = useState(false);
  const [showSegments, setShowSegments] = useState(false);

  const whisperRef     = useRef<WhisperContext | null>(null);
  const stopRef        = useRef<(() => Promise<void>) | null>(null);
  const isStartingRef  = useRef(false);
  const mountedRef     = useRef(true);
  const recordStartRef = useRef<number>(0);
  const sessionIdRef   = useRef(0);
  const stopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timerRef       = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasNewRef      = useRef(false);
  const transcriptRef  = useRef('');
  const historyLoadedRef = useRef(false);

  // Pulse ring animation
  const pulseScale   = useRef(new Animated.Value(1)).current;
  const pulseOpacity = useRef(new Animated.Value(0)).current;
  const pulseLoopRef = useRef<Animated.CompositeAnimation | null>(null);

  // Keep ref in sync so subscribe closures always read latest transcript
  useEffect(() => { transcriptRef.current = transcript; }, [transcript]);

  // Pulse ring — start on recording, reset on any other status
  useEffect(() => {
    pulseLoopRef.current?.stop();
    if (status === 'recording') {
      pulseLoopRef.current = Animated.loop(
        Animated.parallel([
          Animated.sequence([
            Animated.timing(pulseScale,   {toValue: 1.18, duration: 900, useNativeDriver: true}),
            Animated.timing(pulseScale,   {toValue: 1,    duration: 900, useNativeDriver: true}),
          ]),
          Animated.sequence([
            Animated.timing(pulseOpacity, {toValue: 0.35, duration: 900, useNativeDriver: true}),
            Animated.timing(pulseOpacity, {toValue: 0,    duration: 900, useNativeDriver: true}),
          ]),
        ]),
      );
      pulseLoopRef.current.start();
    } else {
      pulseScale.setValue(1);
      pulseOpacity.setValue(0);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  // Persist history — skip the first write triggered by the initial load
  useEffect(() => {
    AsyncStorage.getItem(HISTORY_KEY).then(raw => {
      if (raw) { try { setHistory(JSON.parse(raw)); } catch {} }
      historyLoadedRef.current = true;
    });
  }, []);
  useEffect(() => {
    if (!historyLoadedRef.current) { return; }
    AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(history)).catch(() => {});
  }, [history]);

  // Background → stop recording
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if ((next === 'background' || next === 'inactive') && stopRef.current) {
        stopRealtime();
      }
    });
    return () => sub.remove();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadModel();
    return () => {
      mountedRef.current = false;
      if (stopTimeoutRef.current) {clearTimeout(stopTimeoutRef.current);}
      if (timerRef.current) {clearInterval(timerRef.current);}
      const cleanup = async () => {
        if (stopRef.current) { try { await stopRef.current(); } catch {} }
        whisperRef.current?.release();
      };
      cleanup();
    };
  }, []);

  async function loadModel() {
    setStatus('loading');
    try {
      const ctx = await initWhisper({filePath: MODEL_FILE});
      if (!mountedRef.current) { ctx.release(); return; }
      whisperRef.current = ctx;
      setStatus('ready');
    } catch (e: any) {
      if (!mountedRef.current) { return; }
      Alert.alert('Model load failed', e.message);
      setStatus('idle');
    }
  }

  async function requestMicPermission() {
    if (Platform.OS !== 'android') { return true; }
    const g = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    return g === PermissionsAndroid.RESULTS.GRANTED;
  }

  function startTimer() {
    setElapsedSec(0);
    timerRef.current = setInterval(() => setElapsedSec(s => s + 1), 1000);
  }

  function stopTimer() {
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
  }

  async function startRealtime() {
    if (!whisperRef.current || isStartingRef.current || status === 'recording') { return; }
    isStartingRef.current = true;

    const allowed = await requestMicPermission();
    if (!mountedRef.current) { isStartingRef.current = false; return; }
    if (!allowed) {
      Alert.alert('Permission denied', 'Microphone access is required.');
      isStartingRef.current = false;
      return;
    }

    hasNewRef.current = false;
    setSegments([]);
    setDetectedLang('');
    setCopied(false);
    setStatus('recording');
    recordStartRef.current = Date.now();
    startTimer();

    try {
      const {stop, subscribe} = await whisperRef.current.transcribeRealtime({
        language: language === 'auto' ? 'auto' : language,
        maxThreads: 4,
        realtimeAudioSec: 60,
        realtimeAudioSliceSec: 3,
        realtimeAudioMinSec: 0.5,
      });

      if (!mountedRef.current) { await stop(); isStartingRef.current = false; return; }
      stopRef.current = stop;
      isStartingRef.current = false;
      const thisId = ++sessionIdRef.current;

      subscribe(event => {
        if (!mountedRef.current) { return; }

        if (event.data?.result) {
          const result = event.data.result;
          if (!isHallucination(result)) {
            if (!hasNewRef.current) { hasNewRef.current = true; setTranscript(''); }
            setTranscript(result);
            setSegments(event.data.segments ?? []);
          }
          if (event.data.language && event.data.language !== 'auto') {
            setDetectedLang(event.data.language);
          }
        }

        if (event.isCapturing === false) {
          if (stopTimeoutRef.current) { clearTimeout(stopTimeoutRef.current); stopTimeoutRef.current = null; }
          stopTimer();
          const durationSec = Math.round((Date.now() - recordStartRef.current) / 1000);
          const finalText   = event.data?.result ?? transcriptRef.current;
          const finalLang   = event.data?.language ?? language;
          const displayLanguage =
            finalLang === 'auto'
              ? 'Auto'
              : LANGUAGES.find(l => l.code === finalLang)?.label ?? finalLang.toUpperCase();

          if (finalText && !isHallucination(finalText) && thisId === sessionIdRef.current) {
            setHistory(h =>
              [{id: Date.now(), text: finalText, displayLanguage, timestamp: new Date().toISOString(), durationSec}, ...h]
                .slice(0, MAX_HISTORY),
            );
          }
          stopRef.current = null;
          if (mountedRef.current) { setStatus('ready'); }
        }
      });
    } catch (e: any) {
      isStartingRef.current = false;
      stopTimer();
      if (!mountedRef.current) { return; }
      const msg: string = e?.message ?? '';
      if (msg.includes('-100') || msg.includes('capture') || msg.includes('already')) {
        setStatus('loading');
        try { whisperRef.current?.release(); } catch {}
        whisperRef.current = null;
        loadModel();
      } else {
        setStatus('ready');
        Alert.alert('Recording Error', msg || 'Something went wrong. Please try again.');
      }
    }
  }

  async function stopRealtime() {
    hasNewRef.current = false;
    if (!stopRef.current) { stopTimer(); setStatus('ready'); return; }
    setStatus('stopping');
    stopTimer();
    stopTimeoutRef.current = setTimeout(() => {
      if (mountedRef.current) { stopRef.current = null; setStatus('ready'); }
    }, STOP_TIMEOUT_MS);
    try { await stopRef.current(); } catch {}
  }

  function copyToClipboard(text: string) {
    Clipboard.setString(text);
    setCopied(true);
    setTimeout(() => { if (mountedRef.current) { setCopied(false); } }, 2000);
  }

  const shareText = useCallback(async (text: string) => {
    if (!text) { return; }
    try { await Share.share({message: text}); } catch {}
  }, []);

  function deleteEntry(id: number) { setHistory(h => h.filter(e => e.id !== id)); }

  function clearAllHistory() {
    Alert.alert('Clear History', 'Delete all saved transcriptions?', [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Clear All', style: 'destructive', onPress: () => setHistory([])},
    ]);
  }

  function clearTranscript() {
    setTranscript('');
    setSegments([]);
    setDetectedLang('');
    setShowSegments(false);
  }

  const isRecording = status === 'recording';
  const isStopping  = status === 'stopping';

  const words       = useMemo(() => wordCount(transcript), [transcript]);
  const paraGroups  = useMemo(() => groupSentences(transcript), [transcript]);
  const langLabel   = useMemo(
    () => detectedLang
      ? (LANGUAGES.find(l => l.code === detectedLang)?.label ?? detectedLang.toUpperCase())
      : (LANGUAGES.find(l => l.code === language)?.label ?? language),
    [detectedLang, language],
  );

  // ── History view ────────────────────────────────────────────────────────────
  if (showHistory) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => setShowHistory(false)}>
            <Text style={styles.headerBack}>← Back</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>History</Text>
          {history.length > 0
            ? <TouchableOpacity onPress={clearAllHistory}>
                <Text style={[styles.headerBack, {color: C.recordActive}]}>Clear</Text>
              </TouchableOpacity>
            : <View style={styles.headerSpacer} />}
        </View>

        <ScrollView contentContainerStyle={styles.historyList}>
          {history.length === 0
            ? <Text style={styles.emptyText}>No transcriptions yet.</Text>
            : history.map(e => (
                <HistoryItem
                  key={e.id} entry={e}
                  onCopy={copyToClipboard} onShare={shareText} onDelete={deleteEntry}
                />
              ))}
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ── Record view ─────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <View style={styles.appNameRow}>
          <Image
            source={require('./android/app/src/main/res/mipmap-xhdpi/ic_launcher.png')}
            style={styles.appIcon}
          />
          <Text style={styles.appName}>Speak&Note</Text>
        </View>
        <TouchableOpacity onPress={() => setShowHistory(true)} style={styles.historyBtn}>
          <Text style={styles.historyBtnText}>
            History {history.length > 0 ? `(${history.length})` : ''}
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.transcriptScroll}
        contentContainerStyle={styles.transcriptContent}
        showsVerticalScrollIndicator={false}>
        {status === 'loading' ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator color={C.accent} />
            <Text style={styles.loadingText}>Loading model…</Text>
          </View>
        ) : transcript ? (
          <>
            {paraGroups.map((para, i) => (
              <Text key={i} style={[styles.transcriptText, i > 0 && {marginTop: ms(14)}]}>{para}</Text>
            ))}
            <View style={styles.transcriptMeta}>
              <Text style={styles.metaText}>{words} {words === 1 ? 'word' : 'words'} · {langLabel}</Text>
              <View style={styles.metaActions}>
                <TouchableOpacity onPress={() => copyToClipboard(transcript)}>
                  <Text style={[styles.metaAction, copied && {color: C.success}]}>
                    {copied ? '✓ Copied' : 'Copy'}
                  </Text>
                </TouchableOpacity>
                <Text style={styles.metaSep}>·</Text>
                <TouchableOpacity onPress={() => shareText(transcript)}>
                  <Text style={styles.metaAction}>Share</Text>
                </TouchableOpacity>
                {segments.length > 0 && (
                  <>
                    <Text style={styles.metaSep}>·</Text>
                    <TouchableOpacity onPress={() => setShowSegments(s => !s)}>
                      <Text style={styles.metaAction}>
                        {showSegments ? 'Hide timestamps' : 'Timestamps'}
                      </Text>
                    </TouchableOpacity>
                  </>
                )}
                {!isRecording && (
                  <>
                    <Text style={styles.metaSep}>·</Text>
                    <TouchableOpacity onPress={clearTranscript}>
                      <Text style={[styles.metaAction, {color: C.text2}]}>Clear</Text>
                    </TouchableOpacity>
                  </>
                )}
              </View>
            </View>

            {showSegments && segments.length > 0 && (
              <View style={styles.segmentList}>
                {segments.map((seg, i) => (
                  <View key={i} style={styles.segmentRow}>
                    <Text style={styles.segmentTime}>{msToTimestamp(seg.t0)}</Text>
                    <Text style={styles.segmentText}>{seg.text}</Text>
                  </View>
                ))}
              </View>
            )}
          </>
        ) : (
          <View style={styles.placeholderBox}>
            <Image
              source={require('./android/app/src/main/res/mipmap-xhdpi/ic_launcher.png')}
              style={styles.placeholderIcon}
            />
            <Text style={styles.placeholderTitle}>
              {isRecording ? 'Listening…' : 'Ready to transcribe'}
            </Text>
            {!isRecording && (
              <Text style={styles.placeholderSub}>Choose a language below, then tap Record</Text>
            )}
          </View>
        )}
      </ScrollView>

      <View style={styles.bottom}>
        <Waveform active={isRecording} />

        <View style={styles.statusRow}>
          {isRecording && <View style={styles.statusDot} />}
          <Text style={[styles.statusText, isRecording && {color: C.accent}]}>
            {isRecording
              ? `Listening  ${formatTimer(elapsedSec)}${detectedLang ? `  ·  ${langLabel}` : ''}`
              : isStopping
              ? 'Processing…'
              : ''}
          </Text>
        </View>

        <Text style={styles.langLabel}>Transcription language</Text>
        <View style={styles.langWrap}>
          {LANGUAGES.map(l => (
            <TouchableOpacity
              key={l.code}
              onPress={() => setLanguage(l.code)}
              disabled={isRecording}
              style={[styles.langChip, language === l.code && styles.langChipActive]}>
              <Text style={[styles.langChipText, language === l.code && styles.langChipTextActive]}>
                {l.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <View style={styles.recordBtnWrap}>
          <Animated.View
            style={[styles.recordPulseRing, {transform: [{scale: pulseScale}], opacity: pulseOpacity}]}
            pointerEvents="none"
          />
          <TouchableOpacity
            style={[
              styles.recordBtn,
              isRecording && styles.recordBtnActive,
              (status === 'loading' || isStopping) && styles.recordBtnDisabled,
            ]}
            onPress={isRecording ? stopRealtime : startRealtime}
            disabled={status === 'loading' || isStopping || status === 'idle'}>
            {isStopping
              ? <ActivityIndicator color={isRecording ? '#fff' : C.accent} />
              : <Text style={[styles.recordBtnText, !isRecording && styles.recordBtnTextIdle]}>
                  {isRecording ? '■  Stop' : '● Record'}
                </Text>}
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: C.bg},

  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: ms(20), paddingVertical: ms(14),
    borderBottomWidth: 1, borderBottomColor: C.border,
  },
  appNameRow:    {flexDirection: 'row', alignItems: 'center', gap: ms(8)},
  appIcon:       {width: ms(28), height: ms(28), borderRadius: ms(7)},
  appName:       {fontSize: ms(16), fontWeight: '700', color: C.text, letterSpacing: -0.3},
  headerTitle:   {fontSize: ms(16), fontWeight: '700', color: C.text},
  headerBack:    {fontSize: ms(14), color: C.accent, fontWeight: '500'},
  historyBtn:    {},
  historyBtnText:{fontSize: ms(14), color: C.accent, fontWeight: '500'},

  transcriptScroll:  {flex: 1},
  transcriptContent: {flexGrow: 1, padding: ms(24), paddingBottom: ms(8)},
  transcriptText: {
    fontSize: ms(22), lineHeight: ms(34), color: C.text,
    fontWeight: '400', letterSpacing: 0.1,
  },
  transcriptMeta:  {marginTop: ms(20)},
  metaText:        {fontSize: ms(13), color: C.text2, marginBottom: ms(8)},
  metaActions:     {flexDirection: 'row', alignItems: 'center', gap: ms(4)},
  metaAction:      {fontSize: ms(13), color: C.accent, fontWeight: '500'},
  metaSep:         {fontSize: ms(13), color: C.text3, marginHorizontal: ms(2)},

  segmentList: {marginTop: ms(20), borderTopWidth: 1, borderTopColor: C.border, paddingTop: ms(16)},
  segmentRow:  {flexDirection: 'row', marginBottom: ms(10), gap: ms(12)},
  segmentTime: {fontSize: ms(12), color: C.text3, fontVariant: ['tabular-nums'], width: ms(40), paddingTop: ms(2)},
  segmentText: {flex: 1, fontSize: ms(14), color: C.text2, lineHeight: ms(20)},

  placeholderBox:  {flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: ms(32), paddingHorizontal: ms(24)},
  placeholderIcon: {width: ms(56), height: ms(56), borderRadius: ms(14), marginBottom: ms(16), opacity: 0.55},
  placeholderTitle:{fontSize: ms(16), fontWeight: '500', color: C.text2, textAlign: 'center'},
  placeholderSub:  {fontSize: ms(13), color: C.text3, marginTop: ms(6), lineHeight: ms(19), textAlign: 'center'},

  loadingBox:  {flex: 1, justifyContent: 'center', alignItems: 'center', gap: ms(12), minHeight: ms(200)},
  loadingText: {fontSize: ms(14), color: C.text2},

  bottom: {
    paddingHorizontal: ms(20), paddingBottom: ms(20), paddingTop: ms(12),
    borderTopWidth: 1, borderTopColor: C.border,
    backgroundColor: C.surface,
    shadowColor: '#000', shadowOffset: {width: 0, height: -2},
    shadowOpacity: 0.04, shadowRadius: 8, elevation: 6,
  },

  waveform: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    height: ms(72), gap: ms(4), marginBottom: ms(4),
  },
  waveBar: {
    width: ms(4), height: ms(56), borderRadius: ms(3),
    backgroundColor: C.accent, opacity: 0.45,
  },

  statusRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    marginBottom: ms(12), minHeight: ms(18),
  },
  statusDot: {
    width: ms(6), height: ms(6), borderRadius: ms(3),
    backgroundColor: C.accent, marginRight: ms(6),
  },
  statusText: {fontSize: ms(13), color: C.text2, fontVariant: ['tabular-nums']},

  langLabel: {
    fontSize: ms(11), color: C.text3, letterSpacing: 0.9,
    textTransform: 'uppercase', marginBottom: ms(8),
  },
  langWrap:          {flexDirection: 'row', flexWrap: 'wrap', gap: ms(6), marginBottom: ms(12)},
  langChip:          {paddingHorizontal: ms(12), paddingVertical: ms(6), borderRadius: ms(20), backgroundColor: C.chipBg, borderWidth: 1, borderColor: C.border},
  langChipActive:    {backgroundColor: C.accentLight, borderColor: C.accent},
  langChipText:      {fontSize: ms(13), fontWeight: '500', color: C.text2},
  langChipTextActive:{color: C.accent, fontWeight: '600'},

  recordBtnWrap:   {position: 'relative', alignItems: 'center', justifyContent: 'center'},
  recordPulseRing: {position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: ms(14), borderWidth: 2, borderColor: C.recordActive},
  recordBtn: {
    backgroundColor: 'transparent',
    borderWidth: 2, borderColor: C.recordIdle,
    borderRadius: ms(14),
    paddingVertical: ms(18), alignItems: 'center', justifyContent: 'center',
    width: '100%',
  },
  recordBtnActive:   {backgroundColor: C.recordActive, borderColor: C.recordActive},
  recordBtnDisabled: {borderColor: C.text3, backgroundColor: 'transparent'},
  recordBtnText:     {color: '#fff', fontSize: ms(18), fontWeight: '700', letterSpacing: 0.5},
  recordBtnTextIdle: {color: C.recordIdle},

  historyList: {padding: ms(16), paddingBottom: ms(40)},
  emptyText:   {textAlign: 'center', color: C.text3, fontSize: ms(15), marginTop: ms(60)},

  historyCard: {
    backgroundColor: C.surface, borderRadius: ms(14), padding: ms(16),
    marginBottom: ms(12), borderWidth: 1, borderColor: C.border,
  },
  historyCardTop:      {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: ms(10)},
  historyCardTopContent: {flex: 1},
  historyDate:         {fontSize: ms(14), fontWeight: '700', color: C.text, marginBottom: ms(6)},
  historyMetaRow:      {flexDirection: 'row', gap: ms(6), flexWrap: 'wrap'},
  historyMetaPill:     {backgroundColor: C.chipBg, borderRadius: ms(4), paddingHorizontal: ms(7), paddingVertical: ms(2)},
  historyMetaPillText: {fontSize: ms(11), color: C.text2, fontWeight: '500'},
  deleteBtn:           {fontSize: ms(16), color: C.text3, padding: ms(4)},
  historyText:         {fontSize: ms(15), color: C.text2, lineHeight: ms(22), marginBottom: ms(12), marginTop: ms(10)},
  historyActions:      {flexDirection: 'row', gap: ms(16), borderTopWidth: 1, borderTopColor: C.border, paddingTop: ms(10)},
  historyActionText:   {fontSize: ms(13), color: C.accent, fontWeight: '500'},
  headerSpacer:        {width: 48},
});
