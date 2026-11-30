"""Voice-over with Kokoro (open source, runs locally). One WAV per cue, plus lengths.json.
Setup: python3.13 -m venv out/kokoro/venv && pip install kokoro-onnx==0.6.1, with the two files of
github.com/thewh1teagle/kokoro-onnx release model-files-v1.0 in out/kokoro/models."""
import json, wave
from pathlib import Path
import numpy as np
from kokoro_onnx import Kokoro

here = Path(__file__).resolve().parent
out = here / 'out' / 'audio'
out.mkdir(parents=True, exist_ok=True)
models = here / 'out' / 'kokoro' / 'models'
kokoro = Kokoro(str(models / 'kokoro-v1.0.onnx'), str(models / 'voices-v1.0.bin'))
VOICE = {'narrator': ('af_heart', 1.0), 'worker': ('hm_omega', 0.97), 'payday': ('hf_alpha', 1.0)}
cues = json.loads((here / 'cues.json').read_text(encoding='utf-8'))
lengths = {}
for c in cues:
    voice, speed = VOICE[c['voice']]
    x, rate = kokoro.create(c['say'], voice=voice, speed=speed, lang=c['lang'])
    x = np.asarray(x, dtype=np.float32).squeeze()
    loud = np.flatnonzero(np.abs(x) > 0.01)
    if not len(loud):
        raise SystemExit(f"{c['id']}: silent clip")
    pad = int(rate * 0.08)
    x = x[max(0, loud[0] - pad): loud[-1] + pad]
    rms = float(np.sqrt(np.mean(x ** 2)))
    x = x * (0.09 / rms)                       # the same loudness for all three voices
    x = x * min(1.0, 0.95 / float(np.max(np.abs(x))))
    with wave.open(str(out / f"{c['id']}.wav"), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes((x * 32767).astype('<i2').tobytes())
    lengths[c['id']] = round(len(x) / rate, 3)
(out / 'lengths.json').write_text(json.dumps(lengths, indent=1))
print(len(lengths), 'clips,', round(sum(lengths.values()), 1), 's')
for c in cues:
    s = lengths[c['id']]
    print(c['id'], s, 's', round(len(c['say'].split()) / s, 1), 'words/s')
