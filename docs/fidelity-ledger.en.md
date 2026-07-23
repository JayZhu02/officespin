# Web Player Visual Fidelity Ledger

**English** | [简体中文](./fidelity-ledger.md)

| Comparison | Design reference | Browser-rendered evidence | Result |
| --- | --- | --- | --- |
| Overall structure | Large cover art on the left, playback controls in the middle, and a queue rail on the right | At 1440×900, the three-column proportions remain clear and the queue is separated by a left border | Matched |
| Color and surfaces | True near-black background, restrained green accent, and no gradients | Background is `#090b0a`; green is limited to state, progress, and the active queue item | Matched |
| Type hierarchy | Current track title is the primary visual element, with compact UI labels | Real track titles retain the large type size, and long Chinese titles wrap naturally | Matched; real content determines line wrapping |
| Album artwork | Tall, large artwork with a light border and extremely subtle shadow | Live Spotify artwork keeps the same vertical proportion and visual scale | Matched; artwork must follow the live track |
| Playback controls | Previous, circular primary play control, next, progress, and volume | Icons, circular outline, spacing, and green progress use the same visual language as the reference | Matched |
| Queue | Flat list, fine separators, and a green-highlighted first item | The live queue displays index, track, artist and album, and duration, and remains scrollable | Matched |
| Device selection | Device selector in the upper right, shown open in the reference | Uses an accessible native `<select>` that displays device type and current status on desktop and mobile | Intentional difference; prioritizes keyboard, screen-reader, and mobile system selection |
| Responsive layout | The open desktop layout should continue vertically on narrow screens | At 390×844, artwork, player, device selector, and queue stack in order without horizontal overflow | Matched |

Final verification: desktop and mobile render without broken images or browser-console errors. Device selection remains stable across player polling updates.

## Web administration settings

Reference viewports: desktop `1586×992` and mobile `852×1846`. Browser acceptance testing used the Codex in-app browser at the same viewport sizes.

| Comparison | Design reference | Browser-rendered evidence | Result |
| --- | --- | --- | --- |
| Information architecture | Category rail on the left on desktop; horizontal categories at the top on mobile | Four vertical navigation items remain fixed on the left on desktop; narrow screens switch to horizontally scrollable top tabs | Matched |
| Page title | The active category is the primary heading instead of a generic “Settings” heading | The first view opens directly with “Integrations & Platforms”; heading and description update with the active category | Matched |
| Secret-safety notice | Windows current-account encryption notice below the heading | The page shows a DPAPI notice; APIs return secret status and source without revealing plaintext | Matched |
| Platform selection | Mutually exclusive DingTalk and Feishu cards with clear status | The platforms are saved separately and selected exclusively; each card shows connection and pending-activation status | Matched |
| Platform form scope | Only the selected platform's configuration is visible | Selecting Feishu removes the DingTalk form from the DOM; switching back preserves the draft, and only the active category panel is rendered | Matched |
| Credential editing | Compact App ID, secret, administrator, and message-scope controls | The implementation adds keep, replace, inherit, and clear operations for secrets, together with source status | Intentional enhancement; supports non-disclosure and environment inheritance |
| Spotify | Collapsed section below the primary chat-platform configuration | Spotify authorization is collapsed by default and reveals credentials and OAuth controls only when expanded | Matched |
| Save actions | Test and save/enable actions remain visible in the active configuration context | The test control sits in the platform heading; a save/discard bar is fixed at the bottom of the content area and shows runtime status | Same interaction level; a global save bar avoids duplicate controls across categories |
| Responsive form | Platform cards and forms stack vertically on phones | At `≤760px`, platform cards, configuration rows, secret editors, and numeric inputs become single-column; the `852px` acceptance viewport retains a denser tablet layout | Intentional breakpoint choice between tablet and phone |

Final verification: the desktop first view shows platform selection, active-platform configuration, collapsed Spotify authorization, and save actions in full. The `852×1846` tablet viewport has no horizontal overflow and category navigation remains reachable.
