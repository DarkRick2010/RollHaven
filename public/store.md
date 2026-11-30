---
title: RollHaven
description: Fate character sheets, 1dF rolls with a 3D die, and encrypted sheet sharing between players and the GM.
author: DarkRick2010
image: https://rollhaven-dv4.pages.dev/store-banner.svg
icon: https://rollhaven-dv4.pages.dev/icon.svg
tags:
  - dice
  - tool
manifest: https://rollhaven-dv4.pages.dev/manifest.json
learn-more: https://github.com/DarkRick2010/RollHaven
---

# RollHaven

RollHaven brings **Fate** character sheets and dice rolls into Owlbear Rodeo. Players keep their characters in a side panel, roll with one click, and the whole table sees the result. The GM can follow every shared sheet in one place.

It is a free, community project. There is no account, no subscription and no server of its own: everything is stored in your browser.

> **Language:** the interface is currently in **Brazilian Portuguese**.

## Features

### Character sheets

- Aspects (high concept, trouble and more), skills on the Fate ladder, stunts, extras, description, fate points, refresh, stress tracks and consequences.
- Changes are saved automatically.
- Import a fillable PDF of the Brazilian Portuguese **FATE Básico** character sheet. Other PDFs open the manual editor and list the fields that were found.
- Back up any sheet as a JSON file and import it again later.
- Optional Markdown in the free-text fields (aspects, stunts, extras and description): type `**bold**`, `*italic*`, `- lists` or `> quotes` directly in the field and it is shown formatted on the sheet.

### Rolls

- Each roll is **one Fate die (1dF: −1, 0 or +1) + skill + modifier**. This is a table rule, not the usual 4dF.
- Roll against a difficulty or an opposition, and get the Fate outcome: fail, tie, success or success with style.
- An animated 3D die, a notification for everyone in the room (also while the panel is closed), and a shared roll history.
- Dice and result sounds, with separate on/off switches and volume. The die animation and its speed can be changed too.

### For the GM

- See the sheets your players share in this room, organized in categories.
- Create NPCs.
- Edit a player's shared sheet. The change is sent to the player's device and applied there. If the player changed the sheet in the meantime, you are shown the conflict and choose what to do; nothing is overwritten silently.
- Edits made while a player is offline wait and are delivered when that player is back.

## Getting started

1. Add RollHaven to Owlbear Rodeo with this manifest URL: `https://rollhaven-dv4.pages.dev/manifest.json`
2. Open a room and click the RollHaven icon to open the panel.
3. Import your FATE Básico PDF, or create a blank sheet, then roll from the **Rolagem** (Roll) tab or straight from a skill on your sheet.

Every player who wants to use RollHaven needs the extension enabled in the room.

## How sheet sharing works

- Sharing is set **per sheet** and is **on by default** for new player characters. It can be turned off in the panel menu.
- Shared sheets are **end-to-end encrypted** for the GM of the room. Each room uses its own key per browser, and other players can't read the content.
- Each browser is a separate device. The first key seen for a participant is trusted; any new device stays **pending** until you confirm it, and devices can be revoked or restored under "Dispositivos confiáveis desta sala" (Trusted devices of this room). Revoking only applies to your browser and does not delete what the other device already received.

## Privacy and sync

- Sheets, history and settings are stored in your browser (IndexedDB), separately for each Owlbear account. RollHaven does not operate its own backend or use analytics. Room sharing and synchronization use Owlbear Rodeo's APIs.
- **Rolls are public to the room:** the player and character names, the skill and its level, the die, the modifier, the target and the result are sent to everyone. The sheet itself is never sent with a roll.
- The GM's copies of shared sheets stay in the GM's browser while they are GM in that room. They are removed when the player stops sharing, or after 60 days without contact, unless the GM still has changes that were not delivered.
- Clearing the site data in your browser deletes your sheets and that browser's keys. Keep JSON backups of the sheets you care about.

## Known limitations

- The interface is in Brazilian Portuguese only.
- PDF import recognizes only the fillable Brazilian Portuguese FATE Básico sheet.
- Safari and Brave have not been tested yet.
- Very long sheets can exceed Owlbear's message size limit; they are then not shared, and the panel asks you to shorten the text.

## Support

Questions, bug reports and suggestions are welcome on GitHub: https://github.com/DarkRick2010/RollHaven/issues

## License and credits

RollHaven's code is released under the MIT license. Third-party components keep their own licenses (Manrope font: SIL Open Font License 1.1; dice sounds: CC0), as listed in the repository.

Fate™ is a trademark of Evil Hat Productions, LLC. RollHaven is not affiliated with or endorsed by Evil Hat Productions.

This work is based on Fate Core System and Fate Accelerated Edition (found at https://www.faterpg.com/), products of Evil Hat Productions, LLC, developed, authored, and edited by Leonard Balsera, Brian Engard, Jeremy Keller, Ryan Macklin, Mike Olson, Clark Valentine, Amanda Valentine, Fred Hicks, and Rob Donoghue, and licensed for our use under the Creative Commons Attribution 3.0 Unported license (https://creativecommons.org/licenses/by/3.0/).
