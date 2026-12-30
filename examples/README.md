# Cvit Speech examples

## Browser demo

Follow the [README](../README.md) to build and run the demo. Select **File**, choose the public Ukrainian sample, and select **Transcribe**. Export JSON to view absolute word timestamps. For your own application, see the [`createLocalSpeech` example](../docs/INTEGRATION.md#chat-and-dictation-in-the-browser).

## Transcribe a public recording from the command line

After building the native executable, run these commands from the repository root.

```powershell
New-Item -ItemType Directory -Force .local/tmp | Out-Null
python tools/transcribe_audiobook.py --audio tests/fixtures/human-uk.wav --scratch-dir .local/tmp --language uk --workers 1
```

The command prints JSON with word timestamps. The [server integration contract](../docs/INTEGRATION.md#server-side-audiobook-processing) describes the format.
