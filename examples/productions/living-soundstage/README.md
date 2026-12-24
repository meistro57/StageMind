# Living Soundstage demonstration cartridge

`production.json` and `media/audio/*.wav` are original procedural fixtures
generated offline by `scripts/generate-living-soundstage-audio.ts`. No
commercial recording, sample library or paid generation service is used.

The four scene tracks are:

- **Midnight Honey** — `media/audio/midnight-honey.wav`
- **Gravity Well** — `media/audio/gravity-well.wav`
- **Living Hive** — `media/audio/living-hive.wav`
- **Beyond the Known** — `media/audio/beyond-the-known.wav`

To replace the demonstration audio with professionally produced tracks, keep
the same filenames (or update the matching `audio.assets[].file` and `media`
entries) and replace the WAV files. 24 kHz mono 16-bit WAV is the fixture
format; the stage accepts WAV, MP3, M4A, OGG, OPUS, AAC and FLAC assets.

Copy this directory into `${PRODUCTIONS_DIR:-~/.stagemind/productions}/`, or
import an exported `.stagemind` cartridge from the Director Productions
workspace. The cartridge packages every declared audio asset locally.
