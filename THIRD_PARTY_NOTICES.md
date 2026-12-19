# Third-party notices

The optional **voice call** feature ("Hey <name>, listen") downloads the components below only when the user turns it on
(header ⌨ menu → Voice call → Install). They are installed outside this repository (`~/.agent-manager/voice`) and are not
redistributed here. Versions and SHA-256 hashes are pinned in `app/voicecall/index.js`.

| Component | Version | License | Source |
|---|---|---|---|
| SenseVoice-Small (speech recognition model, int8 ONNX) | 2024-07-17 | [FunASR Model Open Source License v1.1](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) — Copyright (C) 2023-2028 Alibaba Group | [FunAudioLLM/SenseVoice](https://github.com/FunAudioLLM/SenseVoice), ONNX export by [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) |
| Silero VAD (voice activity detection model) | `silero_vad.onnx` from the sherpa-onnx asr-models release | [MIT](https://github.com/snakers4/silero-vad/blob/master/LICENSE) — Copyright (c) 2020-present Silero Team | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) |
| sherpa-onnx-node | 2.0.4 | [Apache-2.0](https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE) | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) |
| @picovoice/pvrecorder-node | 1.2.9 | [Apache-2.0](https://github.com/Picovoice/pvrecorder/blob/main/LICENSE) | [Picovoice/pvrecorder](https://github.com/Picovoice/pvrecorder) |

The model name "SenseVoice-Small" and its files are kept unchanged, as required by section 2.2 of the FunASR Model License.
The license files that come with the model are kept next to it in the install folder (`model/LICENSE`).
