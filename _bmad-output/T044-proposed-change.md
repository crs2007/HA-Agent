# T044: proposed change (NOT APPLIED)

Prepared 2026-11-28. Home Assistant 2026.11.3. HACS reports samsungtv_tizen v1.6.1; the live
`media_player.py` header says it is locally patched ("1.6.2-ha2025-patched").

## Evidence

- Reproduced 2026-11-26 19:11:23, the second `media_player.office_samsungtv` turned on:
  - `open()` of the token file, `websockets.py:91`
  - `time.sleep(0.5)`, `websockets.py:115`
  - Both tracebacks start at `media_player.py:516`, `_gen_installed_app_list` -> `self._ws.app_list()`.
- Since the 2026-11-28 15:45 restart (checked about 19:47): no warning, but neither Tizen entity
  has been on, so this proves nothing.

## Why it happens

- `_ping_device` and the `source_list` property schedule the coroutine `_gen_installed_app_list`
  on the event loop whenever `self._app_list is None`.
- The coroutine calls the synchronous websocket client: token `open()`, socket connect and receive,
  then `time.sleep`.
- In HA 2026.11.3 the `time.sleep` check is `strict=True`: it logs and then raises. The integration
  catches the exception, so the app list is never built and the attempt repeats while the TV is on.
  HA logs the warning only the first time per boot.
- So the automatic app list does not work today. `source_list` is only `TV`, `HDMI`.

## Diff: `/config/media_player.yaml`

`host` and `mac` lines are unchanged and omitted. The file uses CRLF line endings.

```diff
--- a/media_player.yaml
+++ b/media_player.yaml
@@ -1,2 +1,3 @@
 - platform: samsungtv_tizen
   name: office_samsungtv
+  app_list: '{}'
@@ -6,2 +7,3 @@
 - platform: samsungtv_tizen
   name: leavingroom_samsungtv
+  app_list: '{}'
```

The quotes are required. The schema is `cv.string` holding JSON; a bare `{}` is a YAML mapping and
fails validation. These are YAML platform options (no config entry or options flow).

## What the code says

| Point | Result |
|---|---|
| `app_list` set (even `'{}'`) | `_app_list` is not `None`, so `_gen_installed_app_list` is never scheduled. `turn_off` does not reset a manual list. |
| `open()` at line 91 | On the event loop only through `app_list()`. Other callers run in executor threads. Removed. |
| `time.sleep` at line 115 | Same single loop path. Removed. |
| `scan_app_http: false` | Does **not** control either warning. It only gates HTTP polling in `_get_running_app`, which runs in an executor. With an empty list it does nothing, so it is omitted. |
| Behaviour | `source_list` stays `TV`, `HDMI`; source stays `TV/HDMI`. No change from today. |
| `show_logos: none` | Do not add it. Operator precedence at `media_player.py:550` would raise `TypeError` in `update()`. |

### Not covered by this change (same integration, not reached by current config)

- `media_player.py` calls `time.sleep` on the loop for `play_media` key chains containing `+`,
  channel changes, and custom `source_list` entries with numeric delays. HA would raise there.
- If real app names are added to `app_list` later, also set `scan_app_http: false`. Selecting an app
  can still reach `_match_title_to_image`, which calls `open()` on the loop (a third warning).

## Consumers checked

- No live script, automation, storage dashboard or YAML file (other than `media_player.yaml`)
  references either Tizen entity.
- `script.open_netflix_on_samsung_tv` uses the **native** `media_player.samsung_q7_series_65`
  (source `Netflix`, app IDs `3201601007249` and `11101200001`). This change does not touch it.
  No manual app names are needed to keep it working.
- `automation.office_light_activation` uses the native integration's device trigger and entity.
- Both Tizen entities are exposed to Assist (conversation). With `'{}'` they behave as before.
- Not checked: callers outside HA config (external API clients).

## Observation: living room block

The `leavingroom_samsungtv` host does not match the host of the native Q7 config entry, and the
entity was never `on` in the available history (since 2026-11-23) while the native Q7 entity was.
The address is probably stale. This change does not alter it.

## Alternative for Sharon: remove both platforms

Nothing found in HA config uses them, so deleting the two blocks would remove the warnings and the
unused polling. Costs: the two Assist-exposed entities disappear, and it departs from the documented
dual-integration strategy (`ha-coding-conventions.md`, `ha-system-overview.md`), kept for key
sending, WoL and app control. The `'{}'` change is the smaller step.

## Apply (after approval)

1. Pull the live `media_player.yaml` again and compare; stop if it differs from the context above.
2. Copy it to `media_player.yaml.bak_T044_<date>`.
3. Add the two lines.
4. Run the HA configuration check. Stop and restore if it fails.
5. Restart Home Assistant (a legacy YAML platform; plan on a full restart).

## Verify

1. Both entities load; no `samsungtv_tizen` errors apart from the standard "custom integration" notice.
2. Turn the **office** TV on and wait until `media_player.office_samsungtv` is `on`, then 2 more minutes.
   A test with the TV off is not valid.
3. Search the error log and system log for `blocking call` and `samsungtv_tizen`: expect no hits
   after the restart.
4. `source_list` is still `TV`, `HDMI`. Optionally select `HDMI` and confirm no new log entry.
5. The living room entity cannot be verified while it never turns on.

## Rollback

Restore `media_player.yaml.bak_T044_<date>` over `media_player.yaml` (or delete the two added lines),
run the configuration check, restart.
