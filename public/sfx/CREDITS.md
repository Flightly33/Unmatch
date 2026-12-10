# Sound credits

The recorded sounds in this folder were found through [Openverse](https://openverse.org)
and come from [Freesound](https://freesound.org). Every source recording is dedicated to the
public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), so no
attribution is required; the creators are credited here anyway, with thanks.

| Game file | Used for | Source recording | Creator |
|---|---|---|---|
| `kick-1.mp3` | Shots and hard passes | ["Kicking the ball.WAV"](https://freesound.org/people/14FPanskaBubik_Lukas/sounds/418552) | 14FPanskaBubik_Lukas |
| `kick-2.mp3` | Shots and hard passes | ["Ball Kick"](https://freesound.org/people/Nicolas4677/sounds/446639) | Nicolas4677 |
| `touch-1.mp3` … `touch-3.mp3` | Dribble touches, soft passes, headers, deflections | ["Playing with soccer ball.wav"](https://freesound.org/people/Kiano.ow/sounds/594142) | Kiano.ow |
| `bounce-1.mp3` | Ball bouncing on the pitch | ["Soccer Kick.wav"](https://freesound.org/people/musita182/sounds/261267) | musita182 |
| `wall-1.mp3` … `wall-3.mp3` | Ball hitting the arena walls (and the knock of a post hit) | ["kicking a ball against a wall OWI.wav"](https://freesound.org/people/1skyland/sounds/543167) | 1skyland |
| `crowd-loop.mp3` | Crowd murmur under the match | ["outdoor community festival crowd ext medium…"](https://freesound.org/people/kyles/sounds/405314) | kyles |

The clips were trimmed, filtered, level-matched and encoded for the game by
`scripts/sfx/make_sfx.py` from the preview files listed in `scripts/sfx/sources.json`.
Whistles, the post's metallic ring, the net, countdown beeps, goal roars and menu clicks
are synthesized in code (`src/client/audio/audio.ts`).
