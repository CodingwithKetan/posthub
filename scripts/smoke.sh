#!/usr/bin/env bash
# End-to-end smoke test against a running PostHub (default http://localhost:3000).
# Needs: pnpm seed:dev, and docker compose (it reads two ids from the mongo container).
# Optional: node scripts/fake-llm.mjs (AI checks), node scripts/fake-telegram.mjs (publishing checks),
# node scripts/fake-meta.mjs (Facebook and Instagram checks), node scripts/fake-youtube.mjs (YouTube checks),
# node scripts/fake-whatsapp.mjs and node scripts/fake-medium.mjs (WhatsApp and Medium checks).
# Phase 8 (calendar moves, comments, approvals, UTM) reuses the fake Telegram channels.
# Phase 9: FAKE_LI_PART_BYTES=100000 node scripts/fake-linkedin.mjs (LinkedIn checks).
# Phase 10 (group members) reuses the fake Telegram server; start the app with TELEGRAM_MTPROTO_FAKE_BASE.
# Phase 11 (analytics) reuses the fakes above; it restarts the worker once so the follower round runs.
# Clears rate-limit counters first so repeated runs are not throttled.
set -u
BASE=${BASE:-http://localhost:3000}
START=$(date -u +%Y-%m-%dT%H:%M:%SZ) # what this run made (analytics reads every post since)
DIR=$(mktemp -d "${TMPDIR:-/tmp}/phsmoke.XXXX")
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "  pass  $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL  $1"; echo "        $2"; }
check(){ if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "expected [$3] got [$2]"; fi; }
has()  { if grep -q -- "$3" <<<"$2"; then ok "$1"; else bad "$1" "missing [$3] in: ${2:0:300}"; fi; }
hasnt(){ if grep -q -- "$3" <<<"$2"; then bad "$1" "found [$3]"; else ok "$1"; fi; }

docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null

J=(-H "content-type: application/json" -H "origin: $BASE")
signin() { # jar login password
  local csrf; csrf=$(curl -s -c "$1" -b "$1" "$BASE/api/auth/csrf" | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/')
  curl -s -o /dev/null -w "%{http_code}" -c "$1" -b "$1" -X POST "$BASE/api/auth/callback/credentials" \
    --data-urlencode "csrfToken=$csrf" --data-urlencode "login=$2" --data-urlencode "password=$3" --data-urlencode "json=true"
}
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
dest() { curl -s -I -o /dev/null -w "%{redirect_url}" "$1"; } # where a short link leads (HEAD: not counted as a click)

echo "Unauthenticated"
check "page redirects to sign-in" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' $BASE/accounts)" "307 $BASE/sign-in"
check "API returns 401" "$(code $BASE/api/accounts)" "401"
check "sign-in page renders" "$(code $BASE/sign-in)" "200"

echo "Sign-up"
check "write without Origin is blocked" "$(code -X POST -H 'content-type: application/json' -d '{}' $BASE/api/sign-up)" "403"
R=$(curl -s "${J[@]}" -d '{"name":"","email":"nope","password":"short"}' $BASE/api/sign-up)
has "invalid sign-up returns field errors" "$R" '"fields":{"name"'
has "…for every field" "$R" '"password":"Use at least 10 characters"'
EMAIL="editor+$RANDOM@example.com"
SIGNUP=$(printf '{"name":"Esha Editor","email":"%s","password":"long enough password"}' "$EMAIL")
check "valid sign-up" "$(code "${J[@]}" -d "$SIGNUP" $BASE/api/sign-up)" "200"
check "duplicate email conflicts" "$(code "${J[@]}" -d "$SIGNUP" $BASE/api/sign-up)" "409"

echo "Sign-in"
check "wrong password rejected" "$(signin $DIR/x 'dev@posthub.local' 'wrong-password')" "401"
check "dev owner signs in with username" "$(signin $DIR/owner 'admin' 'admin')" "200"
check "dev owner signs in with email" "$(signin $DIR/x2 'dev@posthub.local' 'admin')" "200"
check "new user signs in" "$(signin $DIR/ed "$EMAIL" 'long enough password')" "200"

echo "Accounts (owner)"
H=$(curl -s -D - -o $DIR/acc.json -b $DIR/owner $BASE/api/accounts)
A=$(cat $DIR/acc.json)
has "lists seeded accounts" "$A" '"platform":"telegram"'
check "all 10 seeded accounts (plus any the publishing checks connected)" "$([ "$(grep -c '"isSample":true' <<<"$(jq -c '.accounts[]' <<<"$A")")" -ge 10 ] && echo yes)" "yes"
hasnt "no encrypted tokens in API response" "$A" "encrypted"
hasnt "no token values in API response" "$A" "sample-not-a-real-token"
has "response carries x-request-id" "$H" "x-request-id"
ACC=$(jq -r '[.accounts[] | select(.isSample)][0].id' <<<"$A") # a sample account (real ones may be connected too)
R=$(curl -s -b $DIR/owner "${J[@]}" -X PATCH -d '{"timezone":"Mars/Olympus","postingWindows":[{"days":[1],"start":"18:00","end":"09:00"}]}' $BASE/api/accounts/$ACC)
has "bad time zone rejected with field error" "$R" '"timezone":"Unknown time zone'
has "bad posting window rejected" "$R" '"postingWindows.0.end"'
R=$(curl -s -b $DIR/owner "${J[@]}" -X PATCH -d '{"timezone":"Asia/Kolkata","labels":["Hindi","hindi","Client A"],"defaultHashtags":["#MorningRoutine"],"dailyCap":5}' $BASE/api/accounts/$ACC)
has "valid update saved, labels deduped" "$R" '"labels":\["Hindi","Client A"\]'
has "hashtag stored without #" "$R" '"defaultHashtags":\["MorningRoutine"\]'
check "unknown account id is 404" "$(code -b $DIR/owner $BASE/api/accounts/000000000000000000000000)" "404"
check "account page renders" "$(code -b $DIR/owner $BASE/accounts/$ACC)" "200"
P=$(curl -s -b $DIR/owner $BASE/accounts)
has "accounts page lists broken accounts first" "$P" "Needs attention"
has "accounts page offers Reconnect" "$P" ">Reconnect<"
hasnt "rendered HTML has no token values" "$P" "sample-not-a-real-token"

echo "Workspace isolation and roles"
check "new user's own workspace is empty" "$(curl -s -b $DIR/ed $BASE/api/accounts)" '{"accounts":[]}'
check "new user can't read owner's account" "$(code -b $DIR/ed $BASE/api/accounts/$ACC)" "404"
ADD=$(printf '{"email":"%s","role":"editor"}' "$EMAIL")
check "owner adds new user as editor" "$(code -b $DIR/owner "${J[@]}" -d "$ADD" $BASE/api/workspace/members)" "200"
WS=$(curl -s -b $DIR/owner $BASE/api/workspace/members >/dev/null; curl -s -b $DIR/owner $BASE/settings/workspace | grep -o 'Dev’s workspace' | head -1)
check "owner's workspace name visible" "$WS" "Dev’s workspace"
# Find the dev workspace id via the switch API: editor tries the owner's workspace.
DEVWS=$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval 'db.workspaces.findOne({name:"Dev’s workspace"})._id.toString()')
check "switching to a workspace you're not in is blocked" "$(code -b $DIR/owner "${J[@]}" -d '{"workspaceId":"000000000000000000000000"}' $BASE/api/workspace/switch)" "403"
check "editor switches into owner's workspace" "$(code -b $DIR/ed -c $DIR/ed "${J[@]}" -d "$(printf '{"workspaceId":"%s"}' "$DEVWS")" $BASE/api/workspace/switch)" "200"
check "editor can now read accounts" "$(code -b $DIR/ed $BASE/api/accounts/$ACC)" "200"
check "editor can't change account settings" "$(code -b $DIR/ed "${J[@]}" -X PATCH -d '{"dailyCap":1}' $BASE/api/accounts/$ACC)" "403"
check "editor can't disconnect accounts" "$(code -b $DIR/ed -H "origin: $BASE" -X DELETE $BASE/api/accounts/$ACC)" "403"
check "editor can't change workspace settings" "$(code -b $DIR/ed "${J[@]}" -X PATCH -d '{"requireApproval":false}' $BASE/api/workspace)" "403"
check "editor can't add members" "$(code -b $DIR/ed "${J[@]}" -d '{"email":"x@example.com","role":"owner"}' $BASE/api/workspace/members)" "403"
GROUP=$(printf '{"name":"Smoke group %s","accountIds":["%s"]}' "$RANDOM" "$ACC")
R=$(curl -s -b $DIR/ed "${J[@]}" -d "$GROUP" $BASE/api/account-groups)
has "editor can create a group" "$R" '"group":{"id"'
GID=$(sed -E 's/.*"group":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$R")
check "editor can delete that group" "$(code -b $DIR/ed -H "origin: $BASE" -X DELETE $BASE/api/account-groups/$GID)" "200"
R=$(curl -s -b $DIR/owner "${J[@]}" -X PATCH -d '{"role":"approver"}' $BASE/api/workspace/members/$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval 'db.users.findOne({email:"dev@posthub.local"})._id.toString()'))
has "owner can't demote the last owner" "$R" "at least one owner"

echo "AI (fake model server: node scripts/fake-llm.mjs)"
# The URL the APP uses to reach the fake server. From docker compose: http://host.docker.internal:11500/v1
FAKE_LLM_URL=${FAKE_LLM_URL:-http://localhost:11500/v1}
if ! curl -s -o /dev/null http://localhost:11500/v1/models; then
  echo "  skip  fake model server not running on :11500"
else
  check "editor can't add AI connections" "$(code -b $DIR/ed "${J[@]}" -d '{}' $BASE/api/ai/connections)" "403"
  check "editor can list AI connections (for the model picker)" "$(code -b $DIR/ed $BASE/api/ai/connections)" "200"
  R=$(curl -s -b $DIR/owner "${J[@]}" -d '{"provider":"openai_compatible","baseUrl":"http://127.0.0.1:9/v1","model":"x"}' $BASE/api/ai/connections/probe)
  has "testing an unreachable server reports failure" "$R" '"ok":false'
  R=$(curl -s -b $DIR/owner "${J[@]}" -d "$(printf '{"provider":"openai_compatible","baseUrl":"%s","model":"fake-writer"}' "$FAKE_LLM_URL")" $BASE/api/ai/connections/probe)
  has "testing the fake server passes the JSON check" "$R" '"structured":{"ok":true'
  R=$(curl -s -b $DIR/owner "${J[@]}" -d '{"name":"x","provider":"openai_compatible","models":[{"id":"m","capabilities":["text"]}]}' $BASE/api/ai/connections)
  has "local connection needs a server URL" "$R" '"baseUrl":"Enter the server URL'
  CONN=$(printf '{"name":"Smoke fake %s","provider":"openai_compatible","baseUrl":"%s","apiKey":"sk-smoke-secret-0000","models":[{"id":"fake-writer","capabilities":["text","vision"],"inputPricePerM":1,"outputPricePerM":2},{"id":"fake-image","capabilities":["image"]}]}' "$RANDOM" "$FAKE_LLM_URL")
  R=$(curl -s -b $DIR/owner "${J[@]}" -d "$CONN" $BASE/api/ai/connections)
  has "owner adds a connection" "$R" '"hasKey":true'
  hasnt "the key is not echoed back" "$R" "sk-smoke-secret"
  CID=$(sed -E 's/.*"connection":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$R")
  hasnt "the key is not in the list either" "$(curl -s -b $DIR/owner $BASE/api/ai/connections)" "sk-smoke-secret"
  R=$(curl -s -b $DIR/owner "${J[@]}" -X PUT -d "$(printf '{"tasks":{"copywriting":{"connectionId":"%s","model":"nope"}}}' "$CID")" $BASE/api/ai/settings)
  has "default model must exist on the connection" "$R" "isn't listed on"
  check "owner sets defaults for writing, alt text and images" "$(code -b $DIR/owner "${J[@]}" -X PUT -d "$(printf '{"tasks":{"copywriting":{"connectionId":"%s","model":"fake-writer"},"vision":{"connectionId":"%s","model":"fake-writer"},"image":{"connectionId":"%s","model":"fake-image"}},"moderation":true,"bannedClaims":["best in the world"]}' "$CID" "$CID" "$CID")" $BASE/api/ai/settings)" "200"

  R=$(curl -s -b $DIR/owner "${J[@]}" -X PUT -d '{"body":"Describe it in {{lang}}","note":""}' $BASE/api/ai/templates/alt_text)
  has "template with an unknown variable is rejected" "$R" 'Unknown: {{lang}}'
  R=$(curl -s -b $DIR/owner "${J[@]}" -X PUT -d '{"body":"Alt text in {{language}}, under {{maxLength}}. Topic: {{topic}}. One or two sentences.","note":"smoke"}' $BASE/api/ai/templates/alt_text)
  has "template save creates a version" "$R" '"version":{"key":"alt_text","version":'
  R=$(curl -s -b $DIR/owner "${J[@]}" -d '{"version":0}' $BASE/api/ai/templates/alt_text/restore)
  has "reset to built-in is a new version" "$R" 'Reset to the built-in default'
  check "editor can't edit templates" "$(code -b $DIR/ed "${J[@]}" -X PUT -d '{"body":"x"}' $BASE/api/ai/templates/alt_text)" "403"
  R=$(curl -s -b $DIR/owner "${J[@]}" -d "$(printf '{"name":"Smoke voice %s","description":"Warm","dontWords":["cheap"],"alwaysHashtags":["ChaiCorner"]}' "$RANDOM")" $BASE/api/brand-voices)
  has "owner creates a brand voice" "$R" '"voice":{"id"'
  VID=$(sed -E 's/.*"voice":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$R")

  printf 'not an image' > $DIR/fake.png
  R=$(curl -s -b $DIR/owner -H "origin: $BASE" -F "file=@$DIR/fake.png;type=image/png" $BASE/api/media)
  has "upload checks the bytes, not the name" "$R" "isn't an image"
  printf 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' | base64 --decode > $DIR/one.png
  R=$(curl -s -b $DIR/owner -H "origin: $BASE" -F "file=@$DIR/one.png;type=image/png" $BASE/api/media)
  has "image upload stores size" "$R" '"width":1,"height":1'
  AID=$(sed -E 's/.*"asset":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$R")
  check "media is served to workspace members" "$(code -b $DIR/owner "$BASE/api/media/$AID?size=thumb")" "200"
  check "media is not served without sign-in" "$(code "$BASE/api/media/$AID")" "401"

  R=$(curl -s -b $DIR/owner "${J[@]}" -d '{}' $BASE/api/drafts)
  DID=$(sed -E 's/.*"draft":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$R")
  has "new draft starts invalid, with its issues" "$R" '"valid":false'
  GEN=$(printf '{"draftId":"%s","brief":{"topic":"Monsoon menu launch [url]","language":"en","brandVoiceId":"%s","notes":"From 12 July. 20%% off."},"platforms":["instagram","youtube"],"extraLanguages":["hi"],"images":[{"mediaId":"6f1c2a3e-1b2c-4d5e-8f90-123456789abc","assetId":"%s"}]}' "$DID" "$VID" "$AID")
  R=$(curl -s -b $DIR/owner "${J[@]}" -d "$GEN" --max-time 120 $BASE/api/ai/generate)
  has "generate returns field changes" "$R" '"pointer":"/platformOverrides/instagram/caption"'
  has "…a native Hindi version" "$R" '"pointer":"/localizations/hi/text/title"'
  has "…alt text for the image, by media id" "$R" '"pointer":"/media/6f1c2a3e-1b2c-4d5e-8f90-123456789abc/altText"'
  has "…the brand's always-on hashtag" "$R" '"ChaiCorner"'
  has "…a block for the URL the model invented" "$R" '"code":"invented_url"'
  has "…and cost totals" "$R" '"totals":{"calls":4'
  R=$(curl -s -b $DIR/owner "${J[@]}" -d '{"brief":{"topic":"Repair test [bad-json]","language":"en"},"platforms":[]}' --max-time 60 $BASE/api/ai/generate)
  has "a non-JSON reply is repaired, not failed" "$R" '"generationId"'
  R=$(curl -s -b $DIR/ed "${J[@]}" -d '{"brief":{"topic":"Monsoon menu","language":"en"},"pointer":"/text/title","current":"Old","preset":"shorter"}' $BASE/api/ai/rewrite)
  has "editor can rewrite one field" "$R" '"value":"'
  check "draft save with a stale version is refused" "$(code -b $DIR/owner "${J[@]}" -X PUT -d '{"package":{},"platforms":[],"version":99}' $BASE/api/drafts/$DID)" "409"
  has "usage lists the fake model with a cost" "$(curl -s -b $DIR/owner $BASE/api/ai/usage)" '"model":"fake-writer"'
  if [ "$BASE" = "http://localhost:3000" ]; then
    check "the API key never reaches the logs" "$(docker logs posthub-web-1 2>&1 | grep -c sk-smoke-secret)" "0"
  fi
  check "owner deletes the connection" "$(code -b $DIR/owner -H "origin: $BASE" -X DELETE $BASE/api/ai/connections/$CID)" "200"
  R=$(curl -s -b $DIR/owner "${J[@]}" -d '{"brief":{"topic":"After delete","language":"en"}}' $BASE/api/ai/generate)
  has "with no writing model, generate explains what to do" "$R" '"kind":"not_configured"'
fi

echo "Media and platform checks (Phase 3)"
# A 1920×1080 JPEG rotated by EXIF (shows as 1080×1920), with a camera make and GPS position.
(cd packages/media && node -e '
const sharp = require("sharp");
sharp({ create: { width: 1920, height: 1080, channels: 3, background: { r: 200, g: 120, b: 40 } } })
  .jpeg().withMetadata({ orientation: 6 })
  .withExifMerge({ IFD0: { Make: "SmokePhoneCo" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "19/1 4/1 0/1" } })
  .toFile(process.argv[1]);' "$DIR/gps.jpg")
R=$(curl -s -b $DIR/owner -H "origin: $BASE" -H "content-type: image/jpeg" -H "x-file-name: gps%20photo.jpg" --data-binary @$DIR/gps.jpg $BASE/api/media)
has "raw upload of a photo" "$R" '"kind":"image"'
has "…upright size after EXIF rotation" "$R" '"width":1080,"height":1920'
has "…marked as cleaned" "$R" '"metadataStripped":true'
PID=$(sed -E 's/.*"asset":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$R")
curl -s -b $DIR/owner "$BASE/api/media/$PID" -o $DIR/stored.jpg
check "stored copy has no camera make or GPS" "$(grep -c SmokePhoneCo $DIR/stored.jpg)" "0"
printf 'just some text' > $DIR/notes.txt
R=$(curl -s -b $DIR/owner -H "origin: $BASE" -H "content-type: image/jpeg" --data-binary @$DIR/notes.txt $BASE/api/media)
has "a text file named as an image is refused" "$R" "isn't an image we can read"
check "range request on stored media" "$(curl -s -o /dev/null -w '%{http_code}' -b $DIR/owner -H 'range: bytes=0-99' "$BASE/api/media/$PID")" "206"

D=$(curl -s -b $DIR/owner "${J[@]}" -d '{}' $BASE/api/drafts)
MDID=$(sed -E 's/.*"draft":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$D")
MVER=$(sed -E 's/.*"version":([0-9]+).*/\1/' <<<"$D")
PKG=$(printf '{"schemaVersion":1,"core":{"topic":"Monsoon","language":"en","tone":"","audience":""},"text":{"title":"Monsoon menu","subtitle":"","shortSummary":"","body":"Hot chai is back.","callToAction":""},"seo":{"metaDescription":"","slug":"","primaryKeyword":"","keywords":[]},"taxonomy":{"tags":[],"hashtags":[],"category":"","topics":[]},"media":[{"id":"7a1c2a3e-1b2c-4d5e-8f90-123456789abc","assetId":"%s","type":"image","mimeType":"image/jpeg","width":1080,"height":1920,"altText":"Ginger chai on a rainy window ledge","decorative":false,"order":0,"caption":"","title":"","description":""}],"disclosure":{"aiGenerated":false,"sponsored":false,"madeForKids":false},"platformOverrides":{},"localizations":{},"provenance":{}}' "$PID")
R=$(curl -s -w '\n%{http_code}' -b $DIR/owner "${J[@]}" -X PUT -d "{\"package\":$PKG,\"platforms\":[\"instagram\",\"telegram\"],\"version\":$MVER}" $BASE/api/drafts/$MDID)
check "draft with media saved for Instagram and Telegram" "$(tail -n1 <<<"$R")" "200"
[ "$(tail -n1 <<<"$R")" = "200" ] || echo "    response: $(head -c 400 <<<"$R")"
R=$(curl -s -b $DIR/owner "$BASE/api/media?ids=$PID")
has "…platform copies were requested" "$R" '"key":"instagram.image"'
if [ "$BASE" = "http://localhost:3000" ]; then
  for i in $(seq 1 30); do R=$(curl -s -b $DIR/owner "$BASE/api/media?ids=$PID"); grep -q '"key":"instagram.image","status":"ready"' <<<"$R" && break; sleep 1; done
  has "worker made the Instagram copy" "$R" '"key":"instagram.image","status":"ready","mimeType":"image/jpeg","sizeBytes":[0-9]*,"width":1080,"height":1350'
  has "…and the Telegram copy reuses the original" "$R" '"key":"telegram.photo","status":"ready"'
  L=$(curl -s -b $DIR/owner "${J[@]}" -d '{"variant":"instagram.image"}' $BASE/api/media/$PID/public-link)
  URL=$(sed -E 's/.*"url":"([^"]+)".*/\1/' <<<"$L")
  check "signed public link works without signing in" "$(code "$URL")" "200"
  check "…a tampered signature is refused" "$(code "${URL%?????}AAAAA")" "404"
  check "…another variant with the same signature is refused" "$(code "${URL/instagram.image/telegram.photo}")" "404"
  check "…an expired link is refused" "$(code "$(sed -E 's/e=[0-9]+/e=1000000000/' <<<"$URL")")" "404"
  # Video: made inside the worker image, which has ffmpeg. Carries a GPS location tag.
  if docker exec posthub-worker-1 ffmpeg -v error -y -f lavfi -i testsrc2=size=640x360:rate=30:duration=4 -f lavfi -i sine=duration=4 -c:v libx264 -pix_fmt yuv420p -c:a aac -metadata location=+19.0760+072.8777/ -f mp4 /tmp/smoke.mp4 2>/dev/null && docker cp posthub-worker-1:/tmp/smoke.mp4 $DIR/smoke.mp4 >/dev/null 2>&1; then
    R=$(curl -s -b $DIR/owner -H "origin: $BASE" -H "content-type: video/mp4" -H "x-file-name: smoke.mp4" --data-binary @$DIR/smoke.mp4 $BASE/api/media)
    has "video upload is accepted for processing" "$R" '"status":"processing"'
    VIDA=$(sed -E 's/.*"asset":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$R")
    for i in $(seq 1 40); do R=$(curl -s -b $DIR/owner "$BASE/api/media?ids=$VIDA"); grep -q '"status":"ready"' <<<"$R" && break; sleep 1; done
    has "worker probed the video" "$R" '"width":640,"height":360'
    has "…stripped its location" "$R" '"metadataStripped":true'
    has "…and found H.264 + AAC" "$R" '"videoCodec":"h264","audioCodec":"aac"'
    check "…poster frame served" "$(code -b $DIR/owner "$BASE/api/media/$VIDA?size=thumb")" "200"
    curl -s -b $DIR/owner "$BASE/api/media/$VIDA" -o $DIR/stored.mp4
    check "…stored video has no location tag" "$(grep -c '19.0760' $DIR/stored.mp4)" "0"
    check "…video plays with range requests" "$(curl -s -o /dev/null -w '%{http_code}' -b $DIR/owner -H 'range: bytes=0-1023' "$BASE/api/media/$VIDA")" "206"
  else
    echo "  skip  video (worker container not running)"
  fi
else
  echo "  skip  worker checks (run against the Docker stack on :3000)"
fi

R=$(curl -s -b $DIR/owner "$BASE/api/link-preview?url=http://127.0.0.1/")
has "link preview refuses loopback" "$R" "public internet"
R=$(curl -s -b $DIR/owner "$BASE/api/link-preview?url=http://169.254.169.254/latest/meta-data/")
has "…and the cloud metadata address" "$R" "public internet"
R=$(curl -s -b $DIR/owner "$BASE/api/link-preview?url=http://localhost/")
has "…and localhost by name" "$R" "public internet"
R=$(curl -s -b $DIR/owner "$BASE/api/link-preview?url=http://[::ffff:127.0.0.1]/")
has "…and v4-mapped IPv6" "$R" "public internet"
R=$(curl -s -b $DIR/owner "$BASE/api/link-preview?url=https://example.com:8443/")
has "…and non-standard ports" "$R" "standard ports"

echo "Publishing (Phase 4; fake Telegram: node scripts/fake-telegram.mjs, app started with TELEGRAM_API_BASE pointing at it)"
FAKE_TG=${FAKE_TG:-http://localhost:11600}
TGTOKEN="123456789:AAHsmokeTOKEN_0000000000000000000000"
tgconnect() { curl -s -b ${3:-$DIR/owner} "${J[@]}" -d "$(printf '{"botToken":"%s","chat":"%s"}' "$1" "$2")" $BASE/api/accounts/telegram; }
idof() { sed -E 's/.*"account":\{"id":"([a-f0-9]{24})".*/\1/' <<<"$1"; }
newdraft() { # title body → draft id (a hand-written Telegram post, nothing for AI review)
  local D ID V P
  D=$(curl -s -b $DIR/owner "${J[@]}" -d '{}' $BASE/api/drafts)
  ID=$(jq -r .draft.id <<<"$D"); V=$(jq -r .draft.version <<<"$D")
  P=$(jq -n --arg t "$1" --arg b "$2" '{schemaVersion:1,core:{topic:$t,language:"en",tone:"",audience:""},text:{title:$t,subtitle:"",shortSummary:"",body:$b,callToAction:""},seo:{metaDescription:"",slug:"",primaryKeyword:"",keywords:[]},taxonomy:{tags:[],hashtags:[],category:"",topics:[]},media:[],disclosure:{aiGenerated:false,sponsored:false,madeForKids:false},platformOverrides:{},localizations:{},provenance:{}}')
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PUT -d "$(jq -n --argjson p "$P" --argjson v "$V" '{package:$p,platforms:["telegram"],version:$v}')" $BASE/api/drafts/$ID
  echo "$ID"
}
publish() { # jar draftId accountIdsJSON whenJSON requestId [dryRun]
  curl -s -b $1 "${J[@]}" -d "$(jq -n --arg d "$2" --argjson a "$3" --argjson w "$4" --arg r "$5" --argjson dry "${6:-false}" '{draftId:$d,accountIds:$a,when:$w,spread:false,requestId:$r,dryRun:$dry}')" $BASE/api/posts
}
postjson() { curl -s -b $DIR/owner $BASE/api/posts/$1; }
waitfor() { # postId jq-filter seconds → last JSON
  local R; for i in $(seq 1 $3); do R=$(postjson $1); [ "$(jq -r "$2" <<<"$R")" = "true" ] && break; sleep 1; done; echo "$R"
}
jobof() { jq -c --arg a "$2" '.jobs[] | select(.accountId == $a)' <<<"$1"; }
NOW='{"kind":"now"}'

if ! curl -s -o /dev/null "$FAKE_TG/sent"; then
  echo "  skip  fake Telegram server not running on :11600"
else
  curl -s -o /dev/null -X POST $FAKE_TG/reset
  S=$RANDOM
  R=$(tgconnect "$TGTOKEN" "@smoke_ok_$S")
  if ! grep -q '"account":{"id"' <<<"$R"; then
    echo "  skip  the app isn't using the fake Telegram server (start it with TELEGRAM_API_BASE): ${R:0:200}"
  else
    ok "connect a channel: bot token checked, rights checked, test message sent"
    OKA=$(idof "$R")
    hasnt "…the bot token isn't echoed back" "$R" "smokeTOKEN"
    has "…stored with the channel's @name" "$R" "\"handle\":\"@smoke_ok_$S\""
    has "…the test message reached the channel" "$(curl -s "$FAKE_TG/sent?chat=smoke_ok_$S")" "PostHub is connected"
    hasnt "…the token isn't in the accounts list" "$(curl -s -b $DIR/owner $BASE/api/accounts)" "smokeTOKEN"
    has "a malformed token is a field error" "$(tgconnect '123:short' '@x')" '"botToken"'
    has "a token Telegram rejects says so" "$(tgconnect '123456789:AAHsmokeBADTOKEN_00000000000000000' "@smoke_ok_$S")" "didn’t accept this bot token"
    has "a channel that doesn't exist says so" "$(tgconnect "$TGTOKEN" "@notfound_$S")" "can’t find"
    has "a bot that can't post says how to fix it" "$(tgconnect "$TGTOKEN" "@norights_$S")" "Post messages"
    check "an editor can't connect accounts" "$(code -b $DIR/ed "${J[@]}" -d "$(printf '{"botToken":"%s","chat":"@x"}' "$TGTOKEN")" $BASE/api/accounts/telegram)" "403"
    FLA=$(idof "$(tgconnect "$TGTOKEN" "@flaky_$S")")
    KIA=$(idof "$(tgconnect "$TGTOKEN" "@kicked_$S")")
    DRA=$(idof "$(tgconnect "$TGTOKEN" "@drop_$S")")

    # --- publish now, one account ---
    D1=$(newdraft "Smoke post $S" "Hot chai is back. <b>& more</b> from 12 July.")
    R=$(publish $DIR/owner "$D1" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)
    check "dry run plans it with no blockers" "$(jq -r '.plan.ok' <<<"$R")" "true"
    check "…and creates nothing" "$(jq -r '.post' <<<"$R")" "null"
    R=$(publish $DIR/owner "$D1" "[\"$ACC\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)
    has "a sample account can't be chosen" "$R" "sample account"
    check "an unknown account id can't be chosen" "$(jq -r '.plan.ok' <<<"$(publish $DIR/owner "$D1" "[\"000000000000000000000000\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)")" "false"
    RID=$(uuidgen | tr A-Z a-z)
    R=$(publish $DIR/owner "$D1" "[\"$OKA\"]" "$NOW" "$RID")
    P1=$(jq -r .post.id <<<"$R")
    check "publish now creates a post" "$(jq -r .created <<<"$R")" "true"
    R=$(publish $DIR/owner "$D1" "[\"$OKA\"]" "$NOW" "$RID")
    check "the same request again returns the same post (double click)" "$(jq -r .post.id <<<"$R")" "$P1"
    check "a new request for a scheduled draft is refused" "$(code -b $DIR/owner "${J[@]}" -d "$(jq -n --arg d "$D1" --arg a "$OKA" --arg r "$(uuidgen | tr A-Z a-z)" '{draftId:$d,accountIds:[$a],when:{kind:"now"},requestId:$r}')" $BASE/api/posts)" "409"
    R=$(waitfor $P1 '.post.status == "published"' 30)
    check "the worker published it" "$(jq -r .post.status <<<"$R")" "published"
    check "…with a link to the message" "$(jq -r '.jobs[0].result.url' <<<"$R" | sed -E 's#/[0-9]+$##')" "https://t.me/smoke_ok_$S"
    T=$(curl -s "$FAKE_TG/sent?chat=smoke_ok_$S" | jq -c '[.[] | select(.test | not)]')
    check "…sent exactly once" "$(jq length <<<"$T")" "1"
    check "…as HTML with the text escaped" "$(jq -r '.[0].parseMode' <<<"$T") $(jq -r '.[0].text' <<<"$T" | grep -c '&lt;b&gt;&amp; more')" "HTML 1"
    check "the scheduled draft is locked" "$(code -b $DIR/owner "${J[@]}" -X PUT -d '{"package":{},"platforms":[],"version":1}' $BASE/api/drafts/$D1)" "409"
    hasnt "…and no longer listed in drafts" "$(curl -s -b $DIR/owner $BASE/api/drafts)" "$D1"
    check "…its compose page sends you to the post" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -b $DIR/owner $BASE/compose/$D1)" "307 $BASE/posts/$P1"
    check "post page renders" "$(code -b $DIR/owner $BASE/posts/$P1)" "200"
    has "posts list shows it as published" "$(curl -s -b $DIR/owner "$BASE/api/posts?tab=published")" "$P1"
    OTHER="other+$RANDOM@example.com"
    code "${J[@]}" -d "$(printf '{"name":"Otto Other","email":"%s","password":"long enough password"}' "$OTHER")" $BASE/api/sign-up >/dev/null
    signin $DIR/other "$OTHER" 'long enough password' >/dev/null
    check "another workspace can't see the post" "$(code -b $DIR/other $BASE/api/posts/$P1)" "404"
    check "…or publish to its accounts" "$(jq -r '.plan.ok' <<<"$(publish $DIR/other "$(curl -s -b $DIR/other "${J[@]}" -d '{}' $BASE/api/drafts | jq -r .draft.id)" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)")" "false"

    # --- three accounts: rate limited once, bot removed, connection dropped ---
    D2=$(newdraft "Smoke trouble $S" "Testing what goes wrong.")
    R=$(publish $DIR/owner "$D2" "[\"$FLA\",\"$KIA\",\"$DRA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
    P2=$(jq -r .post.id <<<"$R")
    check "one job per account" "$(jq '.post.counts | add' <<<"$(postjson $P2)")" "3"
    R=$(waitfor $P2 '[.jobs[] | select(.status | IN("scheduled","queued","publishing","retrying"))] | length == 0' 60)
    J1=$(jobof "$R" "$FLA"); J2=$(jobof "$R" "$KIA"); J3=$(jobof "$R" "$DRA")
    check "rate limited (429) → retried and published" "$(jq -r .status <<<"$J1") $(jq -r .attempts <<<"$J1")" "published 2"
    has "…the wait is in its history" "$(jq -c .history <<<"$J1")" '"event":"retryable"'
    check "bot removed (403) → failed at once, not retried" "$(jq -r .status <<<"$J2") $(jq -r .attempts <<<"$J2") $(jq -r .lastError.class <<<"$J2")" "failed 1 permanent"
    check "…and the account is marked broken" "$(curl -s -b $DIR/owner $BASE/api/accounts/$KIA | jq -r .account.status)" "error"
    check "connection cut mid-send → needs a person, not retried" "$(jq -r .status <<<"$J3") $(jq -r .attempts <<<"$J3")" "needs_verification 1"
    check "post shows as partly done" "$(jq -r .post.status <<<"$R")" "needs_verification"
    has "it's listed under Needs attention" "$(curl -s -b $DIR/owner "$BASE/api/posts?tab=attention")" "$P2"
    check "resolve: 'it was posted' with its link" "$(code -b $DIR/owner "${J[@]}" -d '{"outcome":"posted","url":"https://t.me/drop/1"}' $BASE/api/jobs/$(jq -r .id <<<"$J3")/resolve)" "200"
    check "…can't be resolved twice" "$(code -b $DIR/owner "${J[@]}" -d '{"outcome":"not_posted"}' $BASE/api/jobs/$(jq -r .id <<<"$J3")/resolve)" "409"
    check "…post is now partly published" "$(jq -r .post.status <<<"$(postjson $P2)")" "partially_published"
    check "an editor can retry a failed account" "$(code -b $DIR/ed "${J[@]}" -X POST $BASE/api/jobs/$(jq -r .id <<<"$J2")/retry)" "200"
    R=$(waitfor $P2 "[.jobs[] | select(.id == \"$(jq -r .id <<<"$J2")\" and .status == \"failed\" and .attempts == 2)] | length == 1" 30)
    check "…it fails the same way again (still removed)" "$(jq -r --arg a "$KIA" '.jobs[] | select(.accountId == $a) | .status' <<<"$R")" "failed"
    R=$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$P2/retry-with-edits)
    check "retry with edits makes a new draft for just the failed account" "$(jq -c .draft.retryOf.accountIds <<<"$R")" "[\"$KIA\"]"
    check "nothing more went to the rate-limited channel" "$(curl -s "$FAKE_TG/sent?chat=flaky_$S" | jq '[.[] | select(.test | not)] | length')" "1"

    # --- schedule, then take it back ---
    D3=$(newdraft "Smoke later $S" "Tomorrow's post.")
    TOMORROW=$(TZ=Asia/Kolkata date -v+1d +%Y-%m-%d)
    R=$(publish $DIR/owner "$D3" "[\"$OKA\"]" "{\"kind\":\"at\",\"date\":\"$TOMORROW\",\"time\":\"10:30\",\"timezone\":\"Asia/Kolkata\"}" "$(uuidgen | tr A-Z a-z)")
    P3=$(jq -r .post.id <<<"$R")
    check "schedule for tomorrow 10:30 Kolkata" "$(jq -r .post.scheduledAt <<<"$R")" "${TOMORROW}T05:00:00.000Z"
    check "…it waits (scheduled)" "$(jq -r .post.status <<<"$(postjson $P3)")" "scheduled"
    R=$(publish $DIR/owner "$(newdraft "Past $S" "x")" "[\"$OKA\"]" '{"kind":"at","date":"2020-01-01","time":"10:00","timezone":"Asia/Kolkata"}' "$(uuidgen | tr A-Z a-z)" true)
    has "a time in the past is refused" "$R" "passed"
    R=$(curl -s -b $DIR/owner "${J[@]}" -d '{"note":""}' $BASE/api/posts/$P3/send-back)
    check "back to drafts before it went out" "$(jq -r .removed <<<"$R")" "true"
    has "…the draft is editable again" "$(curl -s -b $DIR/owner $BASE/api/drafts)" "$D3"
    check "…the post is gone" "$(code -b $DIR/owner $BASE/api/posts/$P3)" "404"

    # --- approval ---
    WAS=$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval 'db.workspaces.findOne({name:"Dev’s workspace"}).settings.requireApproval')
    curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d '{"requireApproval":true}' $BASE/api/workspace
    D4=$(newdraft "Smoke approval $S" "Needs a second pair of eyes.")
    R=$(publish $DIR/ed "$D4" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
    P4=$(jq -r .post.id <<<"$R")
    check "an editor's post waits for approval" "$(jq -r .needsApproval <<<"$R") $(jq -r .post.status <<<"$(postjson $P4)")" "true pending_approval"
    check "…the editor can't approve it" "$(code -b $DIR/ed "${J[@]}" -X POST $BASE/api/posts/$P4/approve)" "403"
    sleep 6
    check "…nothing was sent while waiting" "$(curl -s "$FAKE_TG/sent?chat=smoke_ok_$S" | jq '[.[] | select(.test | not)] | length')" "1"
    check "the owner approves" "$(code -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$P4/approve)" "200"
    check "…and it goes out" "$(jq -r .post.status <<<"$(waitfor $P4 '.post.status == "published"' 30)")" "published"
    D5=$(newdraft "Smoke sent back $S" "Overstated claim.")
    P5=$(jq -r .post.id <<<"$(publish $DIR/ed "$D5" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")")
    check "the owner sends one back with a note" "$(code -b $DIR/owner "${J[@]}" -d '{"note":"Tone down the discount line."}' $BASE/api/posts/$P5/send-back)" "200"
    check "…the note is on the draft" "$(curl -s -b $DIR/owner $BASE/api/drafts/$D5 | jq -r .draft.returnedNote.note)" "Tone down the discount line."
    curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d "{\"requireApproval\":$WAS}" $BASE/api/workspace

    if [ "$BASE" = "http://localhost:3000" ]; then
      check "the bot token never reaches the logs" "$( (docker logs posthub-web-1; docker logs posthub-worker-1) 2>&1 | grep -c smokeTOKEN)" "0"
    fi
  fi
fi

echo "Facebook and Instagram (Phase 5; fake Meta: node scripts/fake-meta.mjs, app started with META_* pointing at it)"
docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
FAKE_META=${FAKE_META:-http://localhost:11700}
metasignin() { # jar → where PostHub sends the browser after Facebook's dialog
  local S D
  S=$(curl -s -o /dev/null -w '%{redirect_url}' -b $1 -c $1 "$BASE/api/oauth/meta/start")
  D=$(curl -s -o /dev/null -w '%{redirect_url}' "$S")
  curl -s -o /dev/null -w '%{redirect_url}' -b $1 -c $1 "$D"
}
metapick() { # pendingId picksJSON
  curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg p "$1" --argjson k "$2" '{pendingId:$p,picks:$k}')" $BASE/api/accounts/meta
}
metadraft() { # title body platformsJSON mediaJSON overridesJSON hashtagsJSON [provenanceJSON] → draft id
  local D ID V P PV=${7:-}; [ -n "$PV" ] || PV="{}"
  D=$(curl -s -b $DIR/owner "${J[@]}" -d '{}' $BASE/api/drafts)
  ID=$(jq -r .draft.id <<<"$D"); V=$(jq -r .draft.version <<<"$D")
  P=$(jq -n --arg t "$1" --arg b "$2" --argjson m "$4" --argjson o "$5" --argjson h "$6" --argjson pv "$PV" '{schemaVersion:1,core:{topic:$t,language:"en",tone:"",audience:""},text:{title:$t,subtitle:"",shortSummary:"",body:$b,callToAction:""},seo:{metaDescription:"",slug:"",primaryKeyword:"",keywords:[]},taxonomy:{tags:[],hashtags:$h,category:"",topics:[]},media:$m,disclosure:{aiGenerated:false,sponsored:false,madeForKids:false},platformOverrides:$o,localizations:{},provenance:$pv}')
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PUT -d "$(jq -n --argjson p "$P" --argjson pl "$3" --argjson v "$V" '{package:$p,platforms:$pl,version:$v}')" $BASE/api/drafts/$ID
  echo "$ID"
}
acctid() { jq -r --arg p "$2" --arg e "$3" '.accounts[] | select(.platform == $p and .externalId == $e) | .id' <<<"$1" | head -1; }

if ! curl -s -o /dev/null "$FAKE_META/posts"; then
  echo "  skip  fake Meta server not running on :11700"
else
  curl -s -o /dev/null -X POST $FAKE_META/reset
  H=$(curl -s -D - -o /dev/null -b $DIR/owner -c $DIR/owner "$BASE/api/oauth/meta/start")
  LOC=$(grep -i '^location:' <<<"$H" | tr -d '\r' | cut -d' ' -f2)
  if [[ "$LOC" != "$FAKE_META/"*"/dialog/oauth"* ]]; then
    echo "  skip  the app isn't using the fake Meta server (set META_APP_ID, META_APP_SECRET and META_*_BASE): ${LOC:0:200}"
  else
    ok "Continue with Facebook goes to the consent dialog"
    has "…asking for Page and Instagram publishing" "$LOC" "pages_manage_posts%2Cbusiness_management%2Cinstagram_basic%2Cinstagram_content_publish"
    has "…and to read their numbers" "$LOC" "read_insights%2Cinstagram_manage_insights"
    has "…with a state value" "$LOC" "state="
    has "…and a short-lived, http-only state cookie" "$(grep -i '^set-cookie: ph_meta_oauth' <<<"$H")" "HttpOnly"
    check "an editor can't start a sign-in" "$(code -b $DIR/ed "$BASE/api/oauth/meta/start")" "403"

    # Tampered state, and a canceled dialog
    S=$(curl -s -o /dev/null -w '%{redirect_url}' -b $DIR/owner -c $DIR/owner "$BASE/api/oauth/meta/start")
    D=$(curl -s -o /dev/null -w '%{redirect_url}' "$S")
    R=$(curl -s -o /dev/null -w '%{redirect_url}' -b $DIR/owner -c $DIR/owner "$(sed -E 's/state=[^&]+/state=forged/' <<<"$D")")
    has "a callback with someone else's state is refused" "$R" "connect_error=That%20Facebook%20sign-in%20didn"
    curl -s -o /dev/null -X POST $FAKE_META/next-login
    has "canceling on Facebook connects nothing, and says so" "$(metasignin $DIR/owner)" "sign-in%20was%20canceled"

    # The real thing
    R=$(metasignin $DIR/owner)
    has "after Facebook, you pick what to add" "$R" "$BASE/accounts/connect/meta?p="
    PEND=$(sed -E 's/.*p=([a-f0-9]{24}).*/\1/' <<<"$R")
    PG=$(curl -s -b $DIR/owner "$BASE/accounts/connect/meta?p=$PEND")
    has "…the picker lists each Page" "$PG" "Smoke Café"
    has "…with its Instagram account" "$PG" "@smoke.cafe"
    has "…and says why a Page can't be added" "$PG" "Ask a Page admin"
    hasnt "…no tokens in the page" "$PG" "EAAFake"
    hasnt "another person can't see this sign-in's Pages" "$(curl -s -b $DIR/ed "$BASE/accounts/connect/meta?p=$PEND")" "Smoke Café"
    R=$(metapick "$PEND" '[{"platform":"facebook","externalId":"1000000005"}]')
    has "a Page you can only view is refused" "$R" "Ask a Page admin"
    R=$(metapick "$PEND" '[{"platform":"facebook","externalId":"1000000001"},{"platform":"instagram","externalId":"17841000000000001"},{"platform":"facebook","externalId":"1000000002"},{"platform":"instagram","externalId":"17841000000000002"},{"platform":"instagram","externalId":"17841000000000003"},{"platform":"facebook","externalId":"1000000004"}]')
    check "…the sign-in still works after that: six accounts added" "$(jq '.accounts | length' <<<"$R")" "6"
    hasnt "…no tokens in the answer" "$R" "EAAFake"
    check "…Meta's data access end is recorded (about 90 days)" "$(jq -r '.accounts[0].tokenExpiresAt[0:4]' <<<"$R" | grep -c '^20')" "1"
    check "a sign-in can be used once" "$(code -b $DIR/owner "${J[@]}" -d "$(jq -n --arg p "$PEND" '{pendingId:$p,picks:[{platform:"facebook",externalId:"1000000001"}]}')" $BASE/api/accounts/meta)" "404"
    PEND2=$(sed -E 's/.*p=([a-f0-9]{24}).*/\1/' <<<"$(metasignin $DIR/owner)")
    metapick "$PEND2" '[{"platform":"facebook","externalId":"1000000001"}]' >/dev/null
    ALL=$(curl -s -b $DIR/owner $BASE/api/accounts)
    check "signing in again renews the same account, no duplicate" "$(jq '[.accounts[] | select(.externalId == "1000000001")] | length' <<<"$ALL")" "1"
    hasnt "the accounts list has no tokens" "$ALL" "EAAFake"
    FBOK=$(acctid "$ALL" facebook 1000000001); IGOK=$(acctid "$ALL" instagram 17841000000000001)
    FBDROP=$(acctid "$ALL" facebook 1000000002); IGDROP=$(acctid "$ALL" instagram 17841000000000002)
    IGSLOW=$(acctid "$ALL" instagram 17841000000000003); FBEXP=$(acctid "$ALL" facebook 1000000004)
    check "Check now on a good Page" "$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$FBOK/verify | jq -r .account.status)" "active"
    R=$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$FBEXP/verify)
    check "Check now on a Page whose access ended: marked broken" "$(jq -r .account.status <<<"$R")" "error"
    has "…with what to do" "$(jq -r .account.statusReason <<<"$R")" "Reconnect"
    # Back to active by hand, so the publishing check below reaches Facebook.
    docker exec posthub-mongo-1 mongosh posthub --quiet --eval "db.accounts.updateOne({_id:ObjectId('$FBEXP')},{\$set:{status:'active',statusReason:null}})" >/dev/null

    # --- Facebook: text to three Pages ---
    D=$(metadraft "Smoke FB $RANDOM" "Hot chai is back on the menu." '["facebook"]' '[]' '{}' '[]')
    R=$(publish $DIR/owner "$D" "[\"$FBOK\",\"$FBDROP\",\"$FBEXP\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
    PF=$(jq -r .post.id <<<"$R")
    [ "$PF" != "null" ] || echo "    response: ${R:0:400}"
    R=$(waitfor $PF '[.jobs[] | select(.status | IN("scheduled","queued","publishing","retrying"))] | length == 0' 60)
    J1=$(jobof "$R" "$FBOK"); J2=$(jobof "$R" "$FBDROP"); J3=$(jobof "$R" "$FBEXP")
    check "Facebook text post published" "$(jq -r .status <<<"$J1")" "published"
    has "…with a link to it" "$(jq -r .result.url <<<"$J1")" "https://www.facebook.com/1000000001_"
    check "…posted once, with the text" "$(curl -s "$FAKE_META/posts?target=1000000001" | jq -r '[.[] | select(.kind == "text")] | "\(length) \(.[0].message)"')" "1 Hot chai is back on the menu."
    check "connection cut after posting → a person checks, not sent again" "$(jq -r .status <<<"$J2") $(jq -r .attempts <<<"$J2")" "needs_verification 1"
    check "…Facebook got it exactly once" "$(curl -s "$FAKE_META/posts?target=1000000002" | jq length)" "1"
    check "a Page token Facebook rejects → failed, not retried" "$(jq -r .status <<<"$J3") $(jq -r .attempts <<<"$J3") $(jq -r .lastError.class <<<"$J3")" "failed 1 permanent"
    check "…and the account asks to be reconnected" "$(curl -s -b $DIR/owner $BASE/api/accounts/$FBEXP | jq -r .account.status)" "error"

    # --- a photo with alt text, to Facebook and three Instagram accounts ---
    if [ -n "${PID:-}" ]; then
      MEDIA=$(jq -n --arg a "$PID" '[{id:"5b1c2a3e-1b2c-4d5e-8f90-123456789abc",assetId:$a,type:"image",mimeType:"image/jpeg",width:1080,height:1920,altText:"Ginger chai on a rainy window ledge",decorative:false,order:0,caption:"",title:"",description:""}]')
      D=$(metadraft "Smoke photo $RANDOM" "Monsoon special: ginger chai." '["facebook","instagram"]' "$MEDIA" '{"instagram":{"hashtagPlacement":"first_comment"}}' '["chai","monsoon"]')
      R=$(publish $DIR/owner "$D" "[\"$FBOK\",\"$IGOK\",\"$IGDROP\",\"$IGSLOW\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
      PP=$(jq -r .post.id <<<"$R")
      [ "$PP" != "null" ] || echo "    response: ${R:0:600}"
      R=$(waitfor $PP '[.jobs[] | select(.status | IN("scheduled","queued","publishing","retrying"))] | length == 0' 120)
      JF=$(jobof "$R" "$FBOK"); JI=$(jobof "$R" "$IGOK"); JD=$(jobof "$R" "$IGDROP"); JS=$(jobof "$R" "$IGSLOW")
      check "Facebook photo published" "$(jq -r .status <<<"$JF")" "published"
      FP=$(curl -s "$FAKE_META/posts?target=1000000001" | jq -c '[.[] | select(.kind == "photo")][0]')
      check "…uploaded as a file, with its alt text" "$(jq -r '.altText' <<<"$FP") $(jq -r '.file.size > 1000' <<<"$FP")" "Ginger chai on a rainy window ledge true"
      check "Instagram photo published" "$(jq -r .status <<<"$JI")" "published"
      has "…with its Instagram link" "$(jq -r .result.url <<<"$JI")" "https://www.instagram.com/p/FAKE"
      IP=$(curl -s "$FAKE_META/posts?target=17841000000000001" | jq -c '[.[] | select(.kind == "image")][0]')
      check "…caption without the hashtags, alt text on the photo" "$(jq -r '.caption' <<<"$IP") | $(jq -r '.items[0].alt_text' <<<"$IP")" "Monsoon special: ginger chai. | Ginger chai on a rainy window ledge"
      check "…hashtags as the first comment" "$(curl -s "$FAKE_META/posts?target=$(jq -r .id <<<"$IP")" | jq -r '.[0].message')" "#chai #monsoon"
      check "…Instagram downloaded the photo from PostHub's signed link" "$(curl -s "$FAKE_META/fetched" | jq -r '[.[] | select(.status == 200 and .type == "image/jpeg" and .bytes > 1000)] | length > 0')" "true"
      has "…the link is signed and expires" "$(jq -r '.items[0].image_url' <<<"$IP")" "/m/$PID/instagram.image?e="
      check "answer lost after Instagram posted: the container says it's out → published, not posted twice" "$(jq -r .status <<<"$JD") $(curl -s "$FAKE_META/posts?target=17841000000000002" | jq '[.[] | select(.kind == "image")] | length')" "published 1"
      check "slow processing: waited for the container, then published" "$(jq -r .status <<<"$JS") $(jq -r .attempts <<<"$JS")" "published 1"
      check "post page renders" "$(code -b $DIR/owner $BASE/posts/$PP)" "200"
    else
      echo "  skip  photo posts (need the Phase 3 photo from the Docker stack)"
    fi

    if [ "$BASE" = "http://localhost:3000" ]; then
      check "Meta tokens never reach the logs" "$( (docker logs posthub-web-1; docker logs posthub-worker-1) 2>&1 | grep -c EAAFake)" "0"
    fi
  fi
fi

echo "YouTube (Phase 6; fake Google: FAKE_YT_TOKEN_TTL=600 node scripts/fake-youtube.mjs, app started with GOOGLE_* and YOUTUBE_API_BASE pointing at it)"
FAKE_YT=${FAKE_YT:-http://localhost:11800}
# Earlier sections used up the per-minute connect limit.
docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
ytsignin() { # jar email → where PostHub sends the browser after Google (the chooser "click" is faked)
  local S C
  S=$(curl -s -o /dev/null -w '%{redirect_url}' -b $1 -c $1 "$BASE/api/oauth/google/start")
  C=$(curl -s -o /dev/null -w '%{redirect_url}' "${S/\/o\/oauth2\/v2\/auth?//o/oauth2/v2/auth/choose?email=$2&}")
  curl -s -o /dev/null -w '%{redirect_url}' -b $1 -c $1 "$C"
}
ytidof() { sed -E 's#.*/accounts/([a-f0-9]{24}).*#\1#' <<<"$1"; }

if ! curl -s -o /dev/null "$FAKE_YT/sent"; then
  echo "  skip  fake YouTube server not running on :11800"
else
  curl -s -o /dev/null -X POST $FAKE_YT/reset
  H=$(curl -s -D - -o /dev/null -b $DIR/owner -c $DIR/owner "$BASE/api/oauth/google/start")
  LOC=$(grep -i '^location:' <<<"$H" | tr -d '\r' | cut -d' ' -f2)
  if [[ "$LOC" != "$FAKE_YT/o/oauth2/v2/auth"* ]]; then
    echo "  skip  the app isn't using the fake Google server (set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_*/YOUTUBE_API_BASE): ${LOC:0:200}"
  else
    ok "Continue with Google goes to Google's consent screen"
    has "…asking for offline access" "$LOC" "access_type=offline"
    has "…and the upload scope" "$LOC" "youtube.upload"
    has "…with a state value" "$LOC" "state="
    has "…and a short-lived, http-only state cookie" "$(grep -i '^set-cookie: ph_google_oauth' <<<"$H")" "HttpOnly"
    check "an editor can't start a sign-in" "$(code -b $DIR/ed "$BASE/api/oauth/google/start")" "403"

    S=$(curl -s -o /dev/null -w '%{redirect_url}' -b $DIR/owner -c $DIR/owner "$BASE/api/oauth/google/start")
    C=$(curl -s -o /dev/null -w '%{redirect_url}' "${S/\/o\/oauth2\/v2\/auth?//o/oauth2/v2/auth/choose?email=smoke@example.com&}")
    has "a callback with someone else's state is refused" "$(curl -s -o /dev/null -w '%{redirect_url}' -b $DIR/owner -c $DIR/owner "$(sed -E 's/state=[^&]+/state=forged/' <<<"$C")")" "connect_error=That%20Google%20sign-in%20didn"
    curl -s -o /dev/null -X POST -d '{"deny":true}' $FAKE_YT/next-login
    has "canceling on Google connects nothing, and says so" "$(ytsignin $DIR/owner smoke@example.com)" "sign-in%20was%20canceled"
    has "a Google account without a channel is explained" "$(ytsignin $DIR/owner nochannel@example.com)" "no%20YouTube%20channel"

    R=$(ytsignin $DIR/owner smoke@example.com)
    has "after Google, the channel is connected and you land on its page" "$R" "$BASE/accounts/"
    YTOK=$(ytidof "$R")
    PG=$(curl -s -b $DIR/owner "$BASE/accounts/$YTOK?connected=1")
    has "…the page says it's connected" "$PG" "Smoke Kitchen</span> is connected\|Smoke Kitchen is connected"
    has "…and shows today's YouTube quota" "$PG" "YouTube quota today"
    hasnt "…no Google token in the page" "$PG" "ya29\.\|1//fake"
    A=$(curl -s -b $DIR/owner $BASE/api/accounts/$YTOK)
    check "…the channel's name and handle" "$(jq -r '.account | "\(.displayName) \(.handle) \(.platform)"' <<<"$A")" "Smoke Kitchen @smokekitchen youtube"
    hasnt "…no Google token in the answer" "$A" "ya29\.\|1//fake"
    # Many sign-ins in a row: clear the per-minute connect limit first.
    docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
    ytsignin $DIR/owner smoke@example.com >/dev/null
    check "signing in again renews the same channel, no duplicate" "$(curl -s -b $DIR/owner $BASE/api/accounts | jq '[.accounts[] | select(.externalId == "UCsmokekitchen000000001")] | length')" "1"
    YTDROP=$(ytidof "$(ytsignin $DIR/owner drop@example.com)")
    YTDUP=$(ytidof "$(ytsignin $DIR/owner dup@example.com)")
    YTPLAIN=$(ytidof "$(ytsignin $DIR/owner plain@example.com)")
    YTLIM=$(ytidof "$(ytsignin $DIR/owner limited@example.com)")
    YTREV=$(ytidof "$(ytsignin $DIR/owner revoked@example.com)")
    YTSLOW=$(ytidof "$(ytsignin $DIR/owner slow@example.com)")
    YTQ=$(ytidof "$(ytsignin $DIR/owner quota@example.com)")
    check "Check now renews access and finds the channel" "$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$YTOK/verify | jq -r .account.status)" "active"
    R=$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$YTREV/verify)
    check "Check now on a channel whose access Google ended: marked broken" "$(jq -r .account.status <<<"$R")" "error"
    has "…with what to do" "$(jq -r .account.statusReason <<<"$R")" "Reconnect"
    docker exec posthub-mongo-1 mongosh posthub --quiet --eval "db.accounts.updateOne({_id:ObjectId('$YTREV')},{\$set:{status:'active',statusReason:null}})" >/dev/null

    # Caption files
    printf '1\n00:00:00,500 --> 00:00:02,000\nChai is back.\n\n2\n00:00:02,000 --> 00:00:03,900\nWith pakoras.\n' > $DIR/en.srt
    R=$(curl -s -b $DIR/owner -H "origin: $BASE" -H "content-type: application/x-subrip" -H "x-file-name: en.srt" --data-binary @$DIR/en.srt $BASE/api/media)
    check "a caption file uploads as captions, read for cues" "$(jq -r '.asset | "\(.kind) \(.caption.format) \(.caption.cues) \(.status)"' <<<"$R")" "caption srt 2 ready"
    CAP=$(jq -r .asset.id <<<"$R")
    printf 'not captions at all' > $DIR/bad.srt
    has "a broken caption file is refused, saying why" "$(curl -s -b $DIR/owner -H "origin: $BASE" -H "x-file-name: bad.srt" --data-binary @$DIR/bad.srt $BASE/api/media)" "doesn't look like an SRT file"
    check "…caption files have no image preview" "$(code -b $DIR/owner "$BASE/api/media/$CAP?size=thumb")" "404"

    if [ -n "${VIDA:-}" ] && [ -n "${PID:-}" ]; then
      MEDIA=$(jq -n --arg v "$VIDA" --arg p "$PID" --arg c "$CAP" '[{id:"6c1c2a3e-1b2c-4d5e-8f90-123456789abc",assetId:$v,type:"video",mimeType:"video/mp4",width:640,height:360,durationSec:4,order:0,caption:"",title:"",description:"",burnInCaptions:false,captions:[{assetId:$c,format:"srt",language:"en"}]},{id:"6d1c2a3e-1b2c-4d5e-8f90-123456789abc",assetId:$p,type:"image",mimeType:"image/jpeg",width:1080,height:1920,altText:"Ginger chai",decorative:false,order:1,caption:"",title:"",description:""}]')
      OVR=$(jq -n --arg p "$PID" '{youtube:{privacyStatus:"public",thumbnailAssetId:$p,playlistIds:["PLsmoke123456"],categoryId:"26"}}')
      D=$(metadraft "Smoke YouTube $RANDOM" "Monsoon chai, brewed slow." '["youtube"]' "$MEDIA" "$OVR" '[]')
      AT=$(TZ=Asia/Kolkata date -v+90M '+%Y-%m-%d %H:%M' 2>/dev/null || TZ=Asia/Kolkata date -d '+90 min' '+%Y-%m-%d %H:%M')
      WHEN=$(jq -n --arg d "${AT% *}" --arg t "${AT#* }" '{kind:"at",date:$d,time:$t,timezone:"Asia/Kolkata"}')
      IDS="[\"$YTOK\",\"$YTDROP\",\"$YTDUP\",\"$YTPLAIN\",\"$YTLIM\",\"$YTREV\",\"$YTSLOW\",\"$YTQ\"]"
      R=$(publish $DIR/owner "$D" "[\"$YTOK\"]" "$WHEN" "$(uuidgen | tr A-Z a-z)" true)
      check "dry run: a public video scheduled 90 min ahead goes up now, public at the time" "$(jq -r '.plan.items[0] | "\(.publishAt != null) \((.runAt | sub("\\.[0-9]+Z$";"Z") | fromdate) < now + 60)"' <<<"$R")" "true true"
      has "…and says so" "$(jq -r '.plan.items[0].notes[]' <<<"$R")" "YouTube makes it public at the scheduled time"
      Q0=$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval 'JSON.stringify(db.quotausages.find({provider:"youtube"}).sort({day:-1}).limit(1).toArray()[0] ?? {units:0,uploads:0})')
      R=$(publish $DIR/owner "$D" "$IDS" "$WHEN" "$(uuidgen | tr A-Z a-z)")
      PY=$(jq -r .post.id <<<"$R")
      [ "$PY" != "null" ] || echo "    response: ${R:0:600}"
      R=$(waitfor $PY '[.jobs[] | select((.status | IN("scheduled","queued","publishing")) or (.status == "retrying" and .lastError.code != "quota_exceeded"))] | length == 0' 180)
      JO=$(jobof "$R" "$YTOK"); JD=$(jobof "$R" "$YTDROP"); JU=$(jobof "$R" "$YTDUP"); JP=$(jobof "$R" "$YTPLAIN"); JL=$(jobof "$R" "$YTLIM"); JR=$(jobof "$R" "$YTREV"); JS=$(jobof "$R" "$YTSLOW"); JQ=$(jobof "$R" "$YTQ")
      check "YouTube video published" "$(jq -r '"\(.status) \(.attempts)"' <<<"$JO")" "published 1"
      has "…with its watch link" "$(jq -r .result.url <<<"$JO")" "https://www.youtube.com/watch?v="
      V=$(curl -s $FAKE_YT/sent | jq -c '[.videos[] | select(.channelId == "UCsmokekitchen000000001")]')
      check "…uploaded once, private with publishAt, in its category" "$(jq -r '"\(length) \(.[0].privacyStatus) \(.[0].publishAt != null) \(.[0].meta.snippet.categoryId)"' <<<"$V")" "1 private true 26"
      check "…the whole file arrived" "$(jq -r '.[0].bytes' <<<"$V")" "$(wc -c < $DIR/stored.mp4 | tr -d ' ')"
      check "…thumbnail set from the post's photo (a 16:9 JPEG)" "$(jq -r '.[0].thumbnail.type' <<<"$V")" "image/jpeg"
      check "…caption file added, in English" "$(jq -r '.[0].captions | map("\(.language):\(.lines)") | join(",")' <<<"$V")" "en:2"
      check "…added to the playlist" "$(jq -r '.[0].playlists | join(",")' <<<"$V")" "PLsmoke123456"
      check "…no notes beyond the plan's" "$(jq -r '.notes | length' <<<"$JO")" "1"
      has "the post page says when YouTube makes it public" "$(curl -s -b $DIR/owner $BASE/posts/$PY)" "YouTube makes it public"
      check "connection cut after the last chunk: the session had the video, uploaded once" "$(jq -r .status <<<"$JD") $(curl -s $FAKE_YT/sent | jq '[.videos[] | select(.channelId == "UCdropkitchen0000000004")] | length')" "published 1"
      check "slow processing: waited, then published" "$(jq -r .status <<<"$JS")" "published"
      check "a duplicate YouTube rejects → failed, not retried" "$(jq -r '"\(.status) \(.attempts) \(.lastError.class)"' <<<"$JU")" "failed 1 permanent"
      has "…in YouTube's words" "$(jq -r .lastError.message <<<"$JU")" "duplicate"
      check "a channel without custom thumbnails: published, with a note" "$(jq -r .status <<<"$JP")" "published"
      has "…saying to verify the channel" "$(jq -r '.notes | join(" ")' <<<"$JP")" "custom thumbnails until it’s verified"
      check "captions not allowed at sign-in: published" "$(jq -r .status <<<"$JL")" "published"
      has "…with a note about the captions" "$(jq -r '.notes | join(" ")' <<<"$JL")" "Caption files weren’t added"
      check "Google refuses to renew access → failed, not retried" "$(jq -r '"\(.status) \(.attempts) \(.lastError.code)"' <<<"$JR")" "failed 1 token_rejected"
      check "…and the channel asks to be reconnected" "$(curl -s -b $DIR/owner $BASE/api/accounts/$YTREV | jq -r .account.status)" "error"
      check "the project's quota is used up: waits for the reset, no attempt used" "$(jq -r '"\(.status) \(.attempts) \(.lastError.code)"' <<<"$JQ")" "retrying 0 quota_exceeded"
      check "…until 5 min after midnight Pacific" "$(jq -r '.runAt | test("T0[78]:05:00")' <<<"$JQ")" "true"
      curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$PY/cancel
      Q=$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval 'JSON.stringify(db.quotausages.find({provider:"youtube"}).sort({day:-1}).limit(1).toArray()[0] ?? {units:0,uploads:0})')
      check "today's quota counts the 7 uploads YouTube was asked for (the refused one too)" "$(( $(jq -r .uploads <<<"$Q") - $(jq -r .uploads <<<"$Q0") ))" "7"
      check "…and the thumbnails, captions and playlists" "$(( $(jq -r .units <<<"$Q") - $(jq -r .units <<<"$Q0") >= 50*2 + 400 + 50 ))" "1"
      # Google's "quota used up" answer marks the day as full. Put the ledger back as it was, so the
      # fake uploads don't count against a real project and a second run today still gets through.
      docker exec posthub-mongo-1 mongosh posthub --quiet --eval "const q0 = $Q0; const day = '$(jq -r .day <<<"$Q")';
        if (q0.day === day) db.quotausages.updateOne({provider:'youtube', day}, {\$set: {units: q0.units, uploads: q0.uploads}});
        else db.quotausages.deleteOne({provider:'youtube', day});" >/dev/null
    else
      echo "  skip  video posts (need the Phase 3 photo and video from the Docker stack)"
    fi

    if [ "$BASE" = "http://localhost:3000" ]; then
      check "Google tokens never reach the logs" "$( (docker logs posthub-web-1; docker logs posthub-worker-1) 2>&1 | grep -c 'ya29\.fake\|1//fake')" "0"
    fi
  fi
fi

echo "WhatsApp (Phase 7; fake WhatsApp: WEBHOOK_URL=http://localhost:3100/webhooks/whatsapp APP_SECRET=… node scripts/fake-whatsapp.mjs, app started with WHATSAPP_* pointing at it)"
FAKE_WA=${FAKE_WA:-http://localhost:11900}
docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
WORKER=${WORKER:-http://localhost:3100}
WA_VERIFY=${WA_VERIFY:-smoke-verify-token-000000}
WATOKEN="EAAsmoke$(printf 'x%.0s' $(seq 1 60))"
waconnect() { curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg t "$1" --arg p "$2" --arg w "$3" '{accessToken:$t,phoneNumberId:$p,wabaId:$w}')" $BASE/api/accounts/whatsapp; }

if ! curl -s -o /dev/null "$FAKE_WA/sent"; then
  echo "  skip  fake WhatsApp server not running on :11900"
else
  curl -s -o /dev/null -X POST $FAKE_WA/reset
  # Contacts from an earlier run (the fake numbers are all +1 555 000 xxxx).
  if [ "$BASE" = "http://localhost:3000" ]; then
    docker exec posthub-mongo-1 mongosh posthub --quiet --eval 'db.contacts.deleteMany({phone:/^\+1555000/}); db.contactlists.deleteMany({name:/^Smoke WA/}); db.whatsappmessages.deleteMany({to:/^\+1555000/})' >/dev/null
  fi
  R=$(waconnect "$WATOKEN" 123456789012345 555000111222)
  if [ "$(jq -r '.account.platform // empty' <<<"$R")" != "whatsapp" ]; then
    echo "  skip  the app isn't using the fake WhatsApp server (set WHATSAPP_API_BASE): ${R:0:200}"
  else
    WAOK=$(jq -r .account.id <<<"$R")
    check "a business number connects with token, number ID and WABA ID" "$(jq -r '"\(.account.displayName) \(.account.handle)"' <<<"$R")" "Chai Corner +1 555-000-1234"
    check "…its templates are read: 5, of which 3 approved" "$(jq -r '"\(.templates) \(.approved)"' <<<"$R")" "5 3"
    hasnt "…no WhatsApp token in the answer" "$R" "EAAsmoke"
    has "a refused token is explained" "$(waconnect "EAAsmokeBADTOKEN$(printf 'x%.0s' $(seq 1 50))" 123456789012345 555000111222)" "token"
    has "a number from another business account is refused" "$(waconnect "$WATOKEN" 987654321 555000111222)" "isn’t part of that WhatsApp Business Account"
    check "an editor can't connect a number" "$(code -b $DIR/ed "${J[@]}" -d "$(jq -n --arg t "$WATOKEN" '{accessToken:$t,phoneNumberId:"123456789012345",wabaId:"555000111222"}')" $BASE/api/accounts/whatsapp)" "403"
    check "connecting again updates the same number, no duplicate" "$(waconnect "$WATOKEN" 123456789012345 555000111222 >/dev/null; curl -s -b $DIR/owner $BASE/api/accounts | jq '[.accounts[] | select(.platform == "whatsapp" and .externalId == "123456789012345")] | length')" "1"
    T=$(curl -s -b $DIR/owner $BASE/api/whatsapp/templates)
    check "the composer sees the templates by number" "$(jq -r --arg a "$WAOK" '.numbers[] | select(.accountId == $a) | .templates | map(.name) | sort | join(",")' <<<"$T")" "new_article,old_promo,otp_code,spring_sale,weekly_digest"
    has "the account page lists templates and the webhook" "$(curl -s -b $DIR/owner $BASE/accounts/$WAOK)" "weekly_digest"

    # Contacts
    L=$(curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg n "Smoke WA $RANDOM" '{name:$n}')" $BASE/api/contact-lists | jq -r .list.id)
    check "a contact list is created" "${#L}" "24"
    CSV=$'phone,name\n+1 555 000 0002,Asha\n+15550000001,Ravi\n+15550000026,\n+15550000050,Meera\n+15550000404,\nnot-a-number,X\n+15550000429,Kabir'
    R=$(curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg c "$CSV" '{csv:$c,dryRun:true}')" $BASE/api/contact-lists/$L/import)
    check "import preview: 6 rows, 6 without an opt-in, 1 problem" "$(jq -r '.preview | "\(.rows) \(.withoutOptIn) \(.problemCount)"' <<<"$R")" "6 6 1"
    check "…nothing is added by a preview" "$(curl -s -b $DIR/owner "$BASE/api/contacts?listId=$L" | jq .total)" "0"
    R=$(curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg c "$CSV" '{csv:$c,optIn:{source:"website_form",date:"2026-11-01",note:"Smoke"}}')" $BASE/api/contact-lists/$L/import)
    check "import adds 6 with the default opt-in, skips the bad row" "$(jq -r '.result | "\(.added) \(.skippedCount)"' <<<"$R")" "6 1"
    has "…saying why" "$(jq -r '.result.skipped[0].message' <<<"$R")" "isn’t a full number"
    C3=$(curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg l "$L" '{phone:"+15550000003",name:"Opted Out",listIds:[$l],optIn:{source:"in_store",date:"2026-11-02"}}')" $BASE/api/contacts | jq -r .contact.id)
    check "a contact is added by hand" "${#C3}" "24"
    check "…the same number again is refused" "$(code -b $DIR/owner "${J[@]}" -d '{"phone":"+15550000003","optIn":{"source":"in_store","date":"2026-11-02"}}' $BASE/api/contacts)" "409"
    check "…and opted out by hand" "$(curl -s -b $DIR/owner "${J[@]}" -d '{"action":"opt_out"}' $BASE/api/contacts/$C3/opt | jq -r '.contact.optOutSource')" "manual"
    check "an opt-in date in the future is refused" "$(code -b $DIR/owner "${J[@]}" -d '{"phone":"+15550000099","optIn":{"source":"in_store","date":"2099-01-01"}}' $BASE/api/contacts)" "400"

    # A post to the list
    VARS='[{"component":"header","key":"headline","source":{"kind":"field","pointer":"/text/title"}},{"component":"body","key":"first_name","source":{"kind":"contact","field":"name","fallback":"there"}},{"component":"body","key":"summary","source":{"kind":"field","pointer":"/text/body"}}]'
    OVR=$(jq -n --arg l "$L" --argjson v "$VARS" '{whatsapp:{listIds:[$l],template:{name:"weekly_digest",language:"en",variables:$v}}}')
    D=$(metadraft "Smoke WA $RANDOM" "Monsoon chai, brewed slow." '["whatsapp"]' '[]' "$OVR" '[]')
    R=$(publish $DIR/owner "$D" "[\"$WAOK\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)
    has "dry run says who it goes to" "$(jq -r '.plan.items[0].notes | join(" ")' <<<"$R")" "Goes to 6 opted-in contacts; 1 who opted out are skipped"
    NOVAR=$(jq -n --arg l "$L" '{whatsapp:{listIds:[$l],template:{name:"weekly_digest",language:"en",variables:[]}}}')
    D2=$(metadraft "Smoke WA unmapped $RANDOM" "x" '["whatsapp"]' '[]' "$NOVAR" '[]')
    has "a template variable left unmapped blocks publishing" "$(publish $DIR/owner "$D2" "[\"$WAOK\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)" "{{first_name}} has nothing to fill it"
    NOLIST=$(jq -n --argjson v "$VARS" '{whatsapp:{template:{name:"weekly_digest",language:"en",variables:$v}}}')
    D3=$(metadraft "Smoke WA nolist $RANDOM" "x" '["whatsapp"]' '[]' "$NOLIST" '[]')
    has "…and so does picking no list" "$(publish $DIR/owner "$D3" "[\"$WAOK\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)" "at least one contact list"

    R=$(publish $DIR/owner "$D" "[\"$WAOK\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
    PW=$(jq -r .post.id <<<"$R")
    [ "$PW" != "null" ] || echo "    response: ${R:0:600}"
    R=$(waitfor $PW '[.jobs[] | select(.status == "retrying" and .lastError.code == "rate_limited")] | length == 1' 60)
    JW=$(jq -c '.jobs[0]' <<<"$R")
    check "WhatsApp asks to slow down: waits, no attempt used" "$(jq -r '"\(.status) \(.attempts) \(.lastError.code)"' <<<"$JW")" "retrying 0 rate_limited"
    check "…the 5 people before it were handled" "$(jq -r --arg j "$(jq -r .id <<<"$JW")" '.whatsapp[$j].total' <<<"$R")" "5"
    echo "        (waiting about a minute for the throttle to pass)"
    R=$(waitfor $PW '[.jobs[] | select(.status | IN("scheduled","queued","publishing","retrying"))] | length == 0' 150)
    JW=$(jq -c '.jobs[0]' <<<"$R"); JWID=$(jq -r .id <<<"$JW")
    check "the rest went out after the pause: published" "$(jq -r .status <<<"$JW")" "published"
    has "…with a note on who didn't get it (two refused, one failed later by webhook)" "$(jq -r '.notes | join(" ")' <<<"$JW")" "of 6 couldn’t be sent"
    S=$(curl -s $FAKE_WA/sent)
    check "each person got it once (the throttled one too)" "$(jq -r '[.[].to] | sort | join(",")' <<<"$S")" "15550000001,15550000002,15550000404,15550000429"
    check "…not the one who opted out" "$(jq -r '[.[] | select(.to == "15550000003")] | length' <<<"$S")" "0"
    check "…the template filled: header from the title, the name, the body" "$(jq -r '.[] | select(.to == "15550000002") | .components | map(.parameters | map(.text) | join("|")) | join(" / ")' <<<"$S" | sed -E 's/Smoke WA [0-9]+/T/')" "T / Asha|Monsoon chai, brewed slow."
    check "…named parameters sent by name" "$(jq -r '.[] | select(.to == "15550000001") | .components[1].parameters | map(.parameter_name) | join(",")' <<<"$S")" "first_name,summary"
    check "…an empty name falls back" "$(jq -r '.[] | select(.to == "15550000404") | .components[1].parameters[0].text' <<<"$S")" "there"
    check "131050 (they stopped marketing messages) opts them out" "$(curl -s -b $DIR/owner "$BASE/api/contacts?q=0000050" | jq -r '.contacts[0].optOutSource')" "marketing_stopped"
    P=$(curl -s -b $DIR/owner $BASE/api/jobs/$JWID/recipients)
    has "the post lists who didn't get it, and why" "$(jq -r '.recipients | map(.code) | sort | join(",")' <<<"$P")" "131026,131050"
    has "the post page shows delivery counts" "$(curl -s -b $DIR/owner $BASE/posts/$PW)" "Not delivered"

    # Webhook (on the worker's public server)
    WH=$(code -X POST -H "content-type: application/json" -d '{"object":"whatsapp_business_account","entry":[]}' $WORKER/webhooks/whatsapp)
    if [ "$WH" = "503" ] || [ "$WH" = "000" ]; then
      echo "  skip  webhook checks (worker not reachable on :3100 or WHATSAPP_APP_SECRET not set)"
    else
      check "an unsigned webhook is refused" "$WH" "401"
      check "a forged signature is refused" "$(code -X POST -H 'x-hub-signature-256: sha256=00' -d '{}' $WORKER/webhooks/whatsapp)" "401"
      check "Meta's verification with the right token is answered" "$(curl -s "$WORKER/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=$WA_VERIFY&hub.challenge=42424")" "42424"
      check "…with a wrong token, refused" "$(code "$WORKER/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1")" "403"
      sleep 2
      R=$(postjson $PW)
      check "delivery receipts arrive: read, delivered, failed" "$(jq -r --arg j "$JWID" '.whatsapp[$j] | "\(.read) \(.delivered) \(.failed)"' <<<"$R")" "2 1 3"
      curl -s -o /dev/null -X POST -d '{"from":"+15550000002","phoneNumberId":"123456789012345","text":"Stop."}' $FAKE_WA/stop
      sleep 1
      check "a STOP reply opts them out" "$(curl -s -b $DIR/owner "$BASE/api/contacts?q=0000002" | jq -r '.contacts[0].optOutSource')" "stop_reply"
      D4=$(metadraft "Smoke WA again $RANDOM" "Monsoon chai, brewed slow." '["whatsapp"]' '[]' "$OVR" '[]')
      R=$(publish $DIR/owner "$D4" "[\"$WAOK\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true)
      has "…so the next post goes to one fewer" "$(jq -r '.plan.items[0].notes | join(" ")' <<<"$R")" "Goes to 4 opted-in contacts; 3 who opted out"
    fi
    if [ "$BASE" = "http://localhost:3000" ]; then
      check "WhatsApp tokens never reach the logs" "$( (docker logs posthub-web-1; docker logs posthub-worker-1) 2>&1 | grep -c 'EAAsmoke')" "0"
    fi
    hasnt "…nor the account page" "$(curl -s -b $DIR/owner $BASE/accounts/$WAOK)" "EAAsmoke"
  fi
fi

echo "Medium (Phase 7; fake Medium: node scripts/fake-medium.mjs, app started with MEDIUM_API_BASE pointing at it)"
FAKE_MD=${FAKE_MD:-http://localhost:12000}
docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
mdconnect() { curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg p "$1" --arg t "${2:-}" '{profile:$p,token:$t}')" $BASE/api/accounts/medium; }
R=$(mdconnect "https://medium.com/@smokewriter/")
MDH=$(jq -r .account.id <<<"$R")
check "a Medium profile without a token connects for copy and paste" "$(jq -r '"\(.mode) \(.account.handle)"' <<<"$R")" "handoff @smokewriter"
has "a non-Medium link is refused" "$(mdconnect "https://example.com/@x")" "@username"
MDOVR='{"medium":{"tags":["chai","monsoon","recipes","india"],"canonicalUrl":"https://example.com/chai","publishStatus":"draft","license":"cc-40-by"}}'
if ! curl -s -o /dev/null "$FAKE_MD/stories"; then
  echo "  skip  fake Medium server not running on :12000 (API path)"
  IDS="[\"$MDH\"]"
else
  curl -s -o /dev/null -X POST $FAKE_MD/reset
  R=$(mdconnect "@fakewriter" "smokeMediumToken0123456789abcdef")
  MDA=$(jq -r '.account.id // empty' <<<"$R")
  if [ "$(jq -r .mode <<<"$R")" != "api" ]; then
    echo "  skip  the app isn't using the fake Medium server (set MEDIUM_API_BASE): ${R:0:200}"
    IDS="[\"$MDH\"]"
  else
    check "a profile with an existing token posts through the API" "$(jq -r '"\(.mode) \(.account.displayName)"' <<<"$R")" "api Fake Writer"
    hasnt "…no token in the answer" "$R" "smokeMediumToken"
    has "a refused token is explained" "$(mdconnect "@fakewriter" "smokeBADTOKEN0123456789abcdefgh")" "token"
    check "a token for another profile than the one typed is refused" "$(code -b $DIR/owner "${J[@]}" -d '{"profile":"@someoneelse","token":"smokeMediumToken0123456789abcdef"}' $BASE/api/accounts/medium)" "400"
    IDS="[\"$MDH\",\"$MDA\"]"
  fi
fi
D=$(metadraft "Smoke Medium $RANDOM" $'Chai, slowly.\n\n## Why\n\nBecause [rain](https://example.com/rain).' '["medium"]' '[]' "$MDOVR" '[]' '{"/text/body":{"source":"manual","updatedAt":"2026-12-04T00:00:00.000Z"},"/platformOverrides/medium":{"source":"manual","updatedAt":"2026-12-04T00:00:00.000Z"}}')
R=$(publish $DIR/owner "$D" "$IDS" "$NOW" "$(uuidgen | tr A-Z a-z)" true)
check "links typed by hand (body, Medium's original link) don't block" "$(jq -r '.plan.blockers | length' <<<"$R")" "0"
has "dry run: the copy-and-paste profile says it waits for you" "$(jq -r '.plan.items | map(.notes | join(" ")) | join(" ")' <<<"$R")" "No Medium API token"
R=$(publish $DIR/owner "$D" "$IDS" "$NOW" "$(uuidgen | tr A-Z a-z)")
PM=$(jq -r .post.id <<<"$R")
[ "$PM" != "null" ] || echo "    response: ${R:0:600}"
R=$(waitfor $PM '[.jobs[] | select(.status | IN("scheduled","queued","publishing","retrying"))] | length == 0' 60)
JH=$(jobof "$R" "$MDH"); JHID=$(jq -r .id <<<"$JH")
check "copy-and-paste: the job waits for you" "$(jq -r '"\(.status) \(.lastError.code)"' <<<"$JH")" "needs_verification handoff"
has "…the post page says it's your turn" "$(curl -s -b $DIR/owner $BASE/posts/$PM)" "Your turn"
X=$(curl -s -b $DIR/owner $BASE/api/jobs/$JHID/handoff)
check "…the export has title, tags and the original link" "$(jq -r '"\(.tags | join(",")) \(.canonicalUrl) \(.newStoryUrl)"' <<<"$X")" "chai,monsoon,recipes,india https://example.com/chai https://medium.com/new-story"
has "…the story as Markdown" "$(jq -r .markdown <<<"$X")" "## Why"
has "…and as HTML to paste" "$(jq -r .html <<<"$X")" "<h2>Why</h2>"
check "a link that isn't a Medium story is refused" "$(code -b $DIR/owner "${J[@]}" -d '{"url":"https://evil.example/medium.com/x"}' $BASE/api/jobs/$JHID/complete)" "400"
check "pasting the story's link marks it posted" "$(curl -s -b $DIR/owner "${J[@]}" -d '{"url":"https://medium.com/@smokewriter/chai-slowly-0123abcd"}' $BASE/api/jobs/$JHID/complete | jq -r .ok)" "true"
check "…with that link on the post" "$(jobof "$(postjson $PM)" "$MDH" | jq -r '"\(.status) \(.result.url)"')" "published https://medium.com/@smokewriter/chai-slowly-0123abcd"
check "…and only once" "$(code -b $DIR/owner "${J[@]}" -d '{"url":"https://medium.com/@smokewriter/again"}' $BASE/api/jobs/$JHID/complete)" "409"
if [ -n "${MDA:-}" ] && [ "$IDS" != "[\"$MDH\"]" ]; then
  JA=$(jobof "$R" "$MDA")
  check "API profile: the story is created" "$(jq -r '"\(.status) \(.attempts)"' <<<"$JA")" "published 1"
  has "…with its link" "$(jq -r .result.url <<<"$JA")" "https://medium.com/@fakewriter/"
  ST=$(curl -s $FAKE_MD/stories)
  check "…once, as a draft, with license and original link" "$(jq -r '"\(length) \(.[0].publishStatus) \(.[0].license) \(.[0].canonicalUrl)"' <<<"$ST")" "1 draft cc-40-by https://example.com/chai"
  has "…Medium kept three tags, and the post says so" "$(jq -r '.notes | join(" ")' <<<"$JA")" "first 3 tags"
  if [ "$BASE" = "http://localhost:3000" ]; then
    check "Medium tokens never reach the logs" "$( (docker logs posthub-web-1; docker logs posthub-worker-1) 2>&1 | grep -c 'smokeMediumToken')" "0"
  fi
fi

echo "Calendar, approvals, dashboard, audit, UTM (Phase 8)"
check "the dashboard is the home page" "$(curl -s -b $DIR/owner $BASE/ | grep -o 'Needs you' | head -1)" "Needs you"
check "calendar page renders" "$(code -b $DIR/owner $BASE/calendar)" "200"
check "approvals page renders" "$(code -b $DIR/owner $BASE/approvals)" "200"
has "the audit log renders for the owner" "$(curl -s -b $DIR/owner $BASE/settings/audit)" "Export CSV"
has "…an editor is told it's for owners" "$(curl -s -b $DIR/ed $BASE/settings/audit)" "Only owners can see the audit log"
check "…and can't export it" "$(code -b $DIR/ed $BASE/api/audit/export)" "403"
check "the calendar API refuses more than 6 weeks" "$(code -b $DIR/owner "$BASE/api/calendar?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z")" "400"
R=$(curl -s -b $DIR/owner "${J[@]}" -X PATCH -d '{"utm":{"enabled":true,"domains":["not a domain"],"platforms":{},"content":"account"}}' $BASE/api/workspace)
has "a bad UTM domain is a field error" "$R" '"utm.domains.0"'
if [ -z "${OKA:-}" ]; then
  echo "  skip  calendar moves, comments and UTM need the fake Telegram server"
else
  docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
  S=$RANDOM # its own channels (earlier sections reuse $S)
  OKA=$(idof "$(tgconnect "$TGTOKEN" "@p8_ok_$S")")
  FLA=$(idof "$(tgconnect "$TGTOKEN" "@p8_two_$S")")
  WSJSON=$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval 'JSON.stringify(db.workspaces.findOne({name:"Dev’s workspace"}).settings)')
  WAS_APPROVAL=$(jq -r .requireApproval <<<"$WSJSON")
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d '{"requireApproval":false}' $BASE/api/workspace
  day() { local n=$1; [ "${n#-}" = "$n" ] && n="+$n"; TZ=Asia/Kolkata date -v"${n}"d +%F 2>/dev/null || TZ=Asia/Kolkata date -d "$n day" +%F; }
  at() { jq -n --arg d "$1" --arg t "$2" '{kind:"at",date:$d,time:$t,timezone:"Asia/Kolkata"}'; }

  # Schedule a post for the day after tomorrow, then move it.
  D8=$(newdraft "Calendar smoke $S" "Monsoon menu, every evening.")
  R=$(publish $DIR/owner "$D8" "[\"$OKA\",\"$FLA\"]" "$(at "$(day 2)" "10:00")" "$(uuidgen | tr A-Z a-z)")
  P8=$(jq -r .post.id <<<"$R")
  check "a post is scheduled for the calendar" "$(jq -r .post.status <<<"$R")" "scheduled"
  FROM=$(TZ=UTC date -v+1d +%Y-%m-%dT00:00:00Z 2>/dev/null || date -u -d "+1 day" +%Y-%m-%dT00:00:00Z)
  TO=$(TZ=UTC date -v+8d +%Y-%m-%dT00:00:00Z 2>/dev/null || date -u -d "+8 day" +%Y-%m-%dT00:00:00Z)
  C=$(curl -s -b $DIR/owner "$BASE/api/calendar?from=$FROM&to=$TO")
  check "…it's on the calendar, movable, on 2 accounts" "$(jq -r --arg p "$P8" '.items[] | select(.postId == $p) | "\(.movable) \(.accounts | length) \(.status)"' <<<"$C")" "true 2 scheduled"
  move() { curl -s -b ${4:-$DIR/owner} "${J[@]}" -d "$(jq -n --arg d "$2" --arg t "$3" --argjson dry "${5:-false}" '{date:$d,time:$t,timezone:"Asia/Kolkata",dryRun:$dry}')" $BASE/api/posts/$1/reschedule; }
  R=$(move $P8 "$(day -1)" "10:00" $DIR/owner true)
  check "moving into the past is refused (dry run)" "$(jq -r '.plan.ok' <<<"$R")" "false"
  has "…saying why" "$(jq -r '.plan.blockers | join(" ")' <<<"$R")" "already passed"
  check "…and for real" "$(code -b $DIR/owner "${J[@]}" -d "$(jq -n --arg d "$(day -1)" '{date:$d,time:"10:00",timezone:"Asia/Kolkata"}')" $BASE/api/posts/$P8/reschedule)" "400"
  BEFORE=$(postjson $P8)
  GAP=$(jq -r '[.jobs[] | (.runAt | sub("\\.[0-9]+Z$"; "Z") | fromdate)] | max - min' <<<"$BEFORE")
  R=$(move $P8 "$(day 3)" "15:30")
  check "the post moves to a new day and time" "$(jq -r .moved <<<"$R")" "true"
  AFTER=$(postjson $P8)
  check "…its first account at the new time" "$(jq -r '[.jobs[].runAt] | min' <<<"$AFTER" | cut -c1-16)" "$(TZ=UTC date -j -f '%Y-%m-%d %H:%M %z' "$(day 3) 15:30 +0530" +%Y-%m-%dT%H:%M 2>/dev/null || date -u -d "$(day 3) 15:30 +0530" +%Y-%m-%dT%H:%M)"
  check "…the accounts keep their spacing" "$(jq -r '[.jobs[] | (.runAt | sub("\\.[0-9]+Z$"; "Z") | fromdate)] | max - min' <<<"$AFTER")" "$GAP"
  check "…the post's planned time follows" "$(jq -r '.post.scheduledAt' <<<"$AFTER" | cut -c1-16)" "$(jq -r '[.jobs[].runAt] | min' <<<"$AFTER" | cut -c1-16)"
  has "…each account's history says it moved" "$(jq -r '[.jobs[0].history[].event] | join(",")' <<<"$AFTER")" "rescheduled"
  check "an editor can move it too" "$(jq -r .moved <<<"$(move $P8 "$(day 3)" "16:00" $DIR/ed)")" "true"
  check "the audit log has both moves" "$(curl -s -b $DIR/owner "$BASE/api/audit/export?target=$P8" | grep -c 'Moved a post')" "2"
  check "a post that went out can't move" "$(code -b $DIR/owner "${J[@]}" -d "$(jq -n --arg d "$(day 3)" '{date:$d,time:"10:00",timezone:"Asia/Kolkata"}')" $BASE/api/posts/$P1/reschedule)" "409"
  check "someone signed out can't move it" "$(code -b $DIR/x "${J[@]}" -d "$(jq -n --arg d "$(day 3)" '{date:$d,time:"10:00",timezone:"Asia/Kolkata"}')" $BASE/api/posts/$P8/reschedule)" "401"

  # Comments
  check "an empty comment is a field error" "$(curl -s -b $DIR/owner "${J[@]}" -d '{"body":"  "}' $BASE/api/posts/$P8/comments | jq -r '.error.fields.body')" "Write something"
  curl -s -o /dev/null -b $DIR/ed "${J[@]}" -d '{"body":"Can we say \"every evening\"? <script>x</script>"}' $BASE/api/posts/$P8/comments
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -d '{"body":"Yes, from 6 pm."}' $BASE/api/posts/$P8/comments
  CM=$(curl -s -b $DIR/owner $BASE/api/posts/$P8/comments)
  check "comments are listed in order, with who wrote them" "$(jq -r '[.comments[] | "\(.author.name):\(.mine)"] | join(" ")' <<<"$CM")" "Esha Editor:false Dev User:true"
  has "…text is kept as written (escaped when shown)" "$(jq -r '.comments[0].body' <<<"$CM")" "<script>x</script>"
  hasnt "…and never rendered as HTML" "$(curl -s -b $DIR/owner $BASE/posts/$P8)" "<script>x</script>"

  # Approvals: an editor submits, the queue and the badge show it.
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d '{"requireApproval":true}' $BASE/api/workspace
  DA=$(newdraft "Approval smoke $S" "Weekend thali, ask for the jaggery.")
  R=$(publish $DIR/ed "$DA" "[\"$OKA\"]" "$(at "$(day 4)" "11:00")" "$(uuidgen | tr A-Z a-z)")
  PA=$(jq -r .post.id <<<"$R")
  check "an editor's post waits for approval" "$(jq -r .needsApproval <<<"$R")" "true"
  has "…it's in the approvals queue" "$(curl -s -b $DIR/owner $BASE/approvals)" "Approval smoke $S"
  has "…with who submitted it" "$(curl -s -b $DIR/owner $BASE/approvals | sed 's/<!-- -->//g')" "Submitted by Esha Editor"
  has "…the sidebar counts it for approvers" "$(curl -s -b $DIR/owner $BASE/calendar)" "waiting for approval"
  has "…the dashboard asks the approver to review" "$(curl -s -b $DIR/owner $BASE/ | sed 's/<!-- -->//g')" "waiting for your approval"
  check "a waiting post can be moved too" "$(jq -r .moved <<<"$(move $PA "$(day 5)" "11:00")")" "true"
  check "…and stays waiting" "$(jq -r '.post.status' <<<"$(postjson $PA)")" "pending_approval"
  check "the owner approves it" "$(code -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$PA/approve)" "200"
  check "…it keeps the moved time" "$(jq -r '[.jobs[].runAt] | min' <<<"$(postjson $PA)" | cut -c1-10)" "$(TZ=UTC date -j -f '%Y-%m-%d %H:%M %z' "$(day 5) 11:00 +0530" +%Y-%m-%d 2>/dev/null || date -u -d "$(day 5) 11:00 +0530" +%Y-%m-%d)"
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d '{"requireApproval":false}' $BASE/api/workspace

  # AI review can be switched off per workspace.
  aidraft() {
    local D ID V P
    D=$(curl -s -b $DIR/owner "${J[@]}" -d '{}' $BASE/api/drafts); ID=$(jq -r .draft.id <<<"$D"); V=$(jq -r .draft.version <<<"$D")
    P=$(jq -n --arg t "AI review smoke $S" '{schemaVersion:1,core:{topic:$t,language:"en",tone:"",audience:""},text:{title:$t,subtitle:"",shortSummary:"",body:"Cardamom chai, slow brewed.",callToAction:""},seo:{metaDescription:"",slug:"",primaryKeyword:"",keywords:[]},taxonomy:{tags:[],hashtags:[],category:"",topics:[]},media:[],disclosure:{aiGenerated:true,sponsored:false,madeForKids:false},platformOverrides:{},localizations:{},provenance:{"/text/body":{source:"ai",updatedAt:"2026-12-01T00:00:00Z"}}}')
    curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PUT -d "$(jq -n --argjson p "$P" --argjson v "$V" '{package:$p,platforms:["telegram"],version:$v}')" $BASE/api/drafts/$ID
    echo "$ID"
  }
  DAI=$(aidraft)
  has "unread AI text blocks publishing" "$(publish $DIR/owner "$DAI" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true | jq -r '.plan.blockers | join(" ")')" "been reviewed"
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d '{"requireAiReview":false}' $BASE/api/workspace
  check "…not when the workspace turns review off" "$(publish $DIR/owner "$DAI" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true | jq -r '.plan.ok')" "true"
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d '{"requireAiReview":true}' $BASE/api/workspace
  check "…and again when it's back on" "$(publish $DIR/owner "$DAI" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)" true | jq -r '.plan.ok')" "false"
  curl -s -o /dev/null -b $DIR/owner -H "origin: $BASE" -X DELETE $BASE/api/drafts/$DAI

  # UTM: own-domain links are tagged per account at publish time.
  UTMP='{"facebook":{"source":"facebook","medium":"social"},"instagram":{"source":"instagram","medium":"social"},"telegram":{"source":"telegram","medium":"social"},"whatsapp":{"source":"whatsapp","medium":"social"},"medium":{"source":"medium","medium":"social"},"youtube":{"source":"youtube","medium":"social"},"linkedin":{"source":"linkedin","medium":"social"}}'
  R=$(curl -s -b $DIR/owner "${J[@]}" -X PATCH -d "$(jq -n --argjson p "$UTMP" '{utm:{enabled:true,domains:["https://www.KulhadCafe.in/"],platforms:$p,content:"account"}}')" $BASE/api/workspace)
  check "UTM domains are saved cleaned up" "$(jq -r '.workspace.settings.utm.domains | join(",")' <<<"$R")" "kulhadcafe.in"
  DU=$(newdraft "UTM smoke $S" "Menu: https://kulhadcafe.in/menu. Map: https://maps.example.com/k and https://kulhadcafe.in/x?utm_source=print")
  # Links typed by hand (an AI-written link nobody gave would be blocked by the guardrail).
  V=$(curl -s -b $DIR/owner $BASE/api/drafts/$DU | jq -r .draft.version)
  PK=$(curl -s -b $DIR/owner $BASE/api/drafts/$DU | jq -c '.draft.package | .provenance = {"/text/body":{"source":"manual","updatedAt":"2026-12-01T00:00:00Z"}}')
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PUT -d "$(jq -n --argjson p "$PK" --argjson v "$V" '{package:$p,platforms:["telegram"],version:$v}')" $BASE/api/drafts/$DU
  R=$(publish $DIR/owner "$DU" "[\"$OKA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
  PU=$(jq -r .post.id <<<"$R")
  R=$(waitfor $PU '.post.status == "published"' 30)
  check "the UTM post goes out" "$(jq -r .post.status <<<"$R")" "published"
  T=$(curl -s "$FAKE_TG/sent?chat=p8_ok_$S" | jq -r '[.[] | select(.test | not)] | last | .text')
  LK=($(grep -o 'href="[^"]*"' <<<"$T" | sed -E 's/^href="(.*)"$/\1/'))
  check "…every link goes out as a short link" "$(printf '%s\n' "${LK[@]}" | grep -c "^$BASE/l/[A-Za-z0-9]\{7\}$")" "3"
  check "…own links carry source, medium, campaign and the account" "$(dest "${LK[0]}")" "https://kulhadcafe.in/menu?utm_source=telegram&utm_medium=social&utm_campaign=utm-smoke-$S&utm_content=p8-ok-$S"
  check "…other sites are left alone" "$(dest "${LK[1]}")" "https://maps.example.com/k"
  check "…links already tagged are left alone" "$(dest "${LK[2]}")" "https://kulhadcafe.in/x?utm_source=print"
  R=$(curl -s -b $DIR/owner "${J[@]}" -X PATCH -d '{"utm":{"off":true,"source":"","medium":"","content":""}}' $BASE/api/accounts/$OKA)
  check "an account can turn UTM tags off" "$(jq -r .account.utm.off <<<"$R")" "true"
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d '{"utm":{"off":false,"source":"","medium":"","content":""}}' $BASE/api/accounts/$OKA

  # Audit export.
  X=$(curl -s -b $DIR/owner "$BASE/api/audit/export?area=post.")
  check "the audit export is CSV with a header" "$(head -1 <<<"$X" | tr -d '\r')" '"When (UTC)","Who","What","Action","Target type","Target id","Details","Request id"'
  has "…filtered to posts" "$X" '"post.approve"'
  hasnt "…nothing from other areas" "$X" '"member.add"'

  # Put the workspace back the way it was.
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d "$(jq -n --argjson a "$WAS_APPROVAL" --argjson p "$UTMP" '{requireApproval:$a,requireAiReview:true,utm:{enabled:true,domains:[],platforms:$p,content:"account"}}')" $BASE/api/workspace
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$P8/cancel
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$PA/cancel
fi

echo "LinkedIn (Phase 9; fake LinkedIn: FAKE_LI_PART_BYTES=100000 node scripts/fake-linkedin.mjs, app started with LINKEDIN_* pointing at it and LINKEDIN_PAGES=true)"
FAKE_LI=${FAKE_LI:-http://localhost:12100}
docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
lisignin() { # jar member → where PostHub sends the browser after LinkedIn (the "Continue as" click is faked)
  local S C
  S=$(curl -s -o /dev/null -w '%{redirect_url}' -b $1 -c $1 "$BASE/api/oauth/linkedin/start")
  C=$(curl -s -o /dev/null -w '%{redirect_url}' "${S/\/oauth\/v2\/authorization?//oauth/v2/authorization/choose?member=$2&}")
  curl -s -o /dev/null -w '%{redirect_url}' -b $1 -c $1 "$C"
}
lipick() { # pendingId picksJSON
  curl -s -b $DIR/owner "${J[@]}" -d "$(jq -n --arg p "$1" --argjson k "$2" '{pendingId:$p,picks:$k}')" $BASE/api/accounts/linkedin
}
pendof() { sed -E 's/.*p=([a-f0-9]{24}).*/\1/' <<<"$1"; }
lisent() { curl -s $FAKE_LI/sent; }
settled='[.jobs[] | select((.status | IN("scheduled","queued","publishing")) or (.status == "retrying" and .lastError.code != "rate_limited"))] | length == 0'

if ! curl -s -o /dev/null "$FAKE_LI/sent"; then
  echo "  skip  fake LinkedIn server not running on :12100"
else
  curl -s -o /dev/null -X POST $FAKE_LI/reset
  H=$(curl -s -D - -o /dev/null -b $DIR/owner -c $DIR/owner "$BASE/api/oauth/linkedin/start")
  LOC=$(grep -i '^location:' <<<"$H" | tr -d '\r' | cut -d' ' -f2)
  if [[ "$LOC" != "$FAKE_LI/oauth/v2/authorization"* ]]; then
    echo "  skip  the app isn't using the fake LinkedIn server (set LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, LINKEDIN_PAGES=true and LINKEDIN_*_BASE): ${LOC:0:200}"
  else
    ok "Continue with LinkedIn goes to LinkedIn's consent screen"
    has "…asking to post as the member and their Pages" "$LOC" "scope=r_basicprofile+w_member_social+w_organization_social"
    has "…and to see which Pages they run" "$LOC" "rw_organization_admin"
    has "…and to read post and follower numbers" "$LOC" "r_member_postAnalytics+r_member_profileAnalytics"
    has "…with a state value" "$LOC" "state="
    has "…and a short-lived, http-only state cookie" "$(grep -i '^set-cookie: ph_linkedin_oauth' <<<"$H")" "HttpOnly"
    check "an editor can't start a sign-in" "$(code -b $DIR/ed "$BASE/api/oauth/linkedin/start")" "403"
    S=$(curl -s -o /dev/null -w '%{redirect_url}' -b $DIR/owner -c $DIR/owner "$BASE/api/oauth/linkedin/start")
    C=$(curl -s -o /dev/null -w '%{redirect_url}' "${S/\/oauth\/v2\/authorization?//oauth/v2/authorization/choose?member=aSmoke01&}")
    has "a callback with someone else's state is refused" "$(curl -s -o /dev/null -w '%{redirect_url}' -b $DIR/owner -c $DIR/owner "$(sed -E 's/state=[^&]+/state=forged/' <<<"$C")")" "connect_error=That%20LinkedIn%20sign-in%20didn"
    curl -s -o /dev/null -X POST -d '{"deny":true}' $FAKE_LI/next-login
    has "canceling on LinkedIn connects nothing, and says so" "$(lisignin $DIR/owner aSmoke01)" "sign-in%20was%20canceled"

    R=$(lisignin $DIR/owner aSmoke01)
    has "after LinkedIn, you pick what to add" "$R" "$BASE/accounts/connect/linkedin?p="
    PEND=$(pendof "$R")
    PG=$(curl -s -b $DIR/owner "$BASE/accounts/connect/linkedin?p=$PEND")
    has "…the picker lists the member's profile" "$PG" "Asha Rao"
    has "…and each Company Page they have a role on" "$PG" "Kulhad Café"
    has "…with their role" "$PG" "a Content admin"
    has "…and says why a Page can't be added" "$PG" "A Super admin can make you a Content admin"
    hasnt "…no tokens in the page" "$PG" "AQV[A-Za-z0-9]\{20\}"
    hasnt "another person can't see this sign-in's Pages" "$(curl -s -b $DIR/ed "$BASE/accounts/connect/linkedin?p=$PEND")" "Kulhad Café"
    has "a Page you can only view is refused" "$(lipick "$PEND" '[{"kind":"organization","externalId":"1005"}]')" "can’t post"
    R=$(lipick "$PEND" '[{"kind":"person","externalId":"aSmoke01"},{"kind":"organization","externalId":"1001"},{"kind":"organization","externalId":"1002"},{"kind":"organization","externalId":"1003"},{"kind":"organization","externalId":"1004"}]')
    check "…the sign-in still works after that: profile and four Pages added" "$(jq '.accounts | length' <<<"$R")" "5"
    check "…each says whether it's a profile or a Page" "$(jq -r '[.accounts[].linkedinKind] | join(",")' <<<"$R")" "person,organization,organization,organization,organization"
    check "…access ends in about 60 days" "$(jq -r '.accounts[0].tokenExpiresAt | sub("\\.[0-9]+Z$";"Z") | fromdate - now | . > 59*86400 and . < 61*86400' <<<"$R")" "true"
    hasnt "…no tokens in the answer" "$R" "AQV[A-Za-z0-9]\{20\}"
    check "a sign-in can be used once" "$(code -b $DIR/owner "${J[@]}" -d "$(jq -n --arg p "$PEND" '{pendingId:$p,picks:[{kind:"person",externalId:"aSmoke01"}]}')" $BASE/api/accounts/linkedin)" "404"
    R=$(lipick "$(pendof "$(lisignin $DIR/owner aSmoke01)")" '[{"kind":"organization","externalId":"1001"}]')
    check "signing in again for one Page renews the other four too" "$(jq -r .renewed <<<"$R")" "4"
    ALL=$(curl -s -b $DIR/owner $BASE/api/accounts)
    check "…no duplicates" "$(jq '[.accounts[] | select(.platform == "linkedin")] | length' <<<"$ALL")" "5"
    hasnt "the accounts list has no tokens" "$ALL" "AQV[A-Za-z0-9]\{20\}"
    LIME=$(acctid "$ALL" linkedin aSmoke01); LIOK=$(acctid "$ALL" linkedin 1001); LISLOW=$(acctid "$ALL" linkedin 1002)
    LIBUSY=$(acctid "$ALL" linkedin 1003); LIDROP=$(acctid "$ALL" linkedin 1004)
    check "Check now on a Page" "$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$LIOK/verify | jq -r .account.status)" "active"
    curl -s -o /dev/null -X POST -d '{"org":"1001","role":"ANALYST"}' $FAKE_LI/set-role
    R=$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$LIOK/verify)
    check "Check now after losing the Page's admin role: marked broken" "$(jq -r .account.status <<<"$R")" "error"
    has "…with what to do" "$(jq -r .account.statusReason <<<"$R")" "no longer have a role on this Page"
    curl -s -o /dev/null -X POST -d '{"org":"1001","role":"ADMINISTRATOR"}' $FAKE_LI/set-role
    check "…and fine again once the role is back" "$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$LIOK/verify | jq -r .account.status)" "active"
    has "the account page says what it is" "$(curl -s -b $DIR/owner $BASE/accounts/$LIOK)" "Company Page"

    # --- text with LinkedIn's reserved characters, to the profile and three Pages ---
    TXT="Chai (₹40) & samosa_s [new] at kulhad.in/menu #Monsoon $RANDOM"
    D=$(metadraft "Smoke LinkedIn $RANDOM" "$TXT" '["linkedin"]' '[]' '{}' '[]')
    R=$(publish $DIR/owner "$D" "[\"$LIME\",\"$LIOK\",\"$LIBUSY\",\"$LIDROP\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
    PL=$(jq -r .post.id <<<"$R")
    [ "$PL" != "null" ] || echo "    response: ${R:0:600}"
    R=$(waitfor $PL "$settled" 90)
    JM=$(jobof "$R" "$LIME"); JO=$(jobof "$R" "$LIOK"); JB=$(jobof "$R" "$LIBUSY"); JD=$(jobof "$R" "$LIDROP")
    check "LinkedIn text post published on the profile" "$(jq -r '"\(.status) \(.attempts)"' <<<"$JM")" "published 1"
    has "…with a link to it" "$(jq -r .result.url <<<"$JM")" "https://www.linkedin.com/feed/update/urn:li:share:"
    P=$(lisent | jq -c '[.posts[] | select(.author == "urn:li:person:aSmoke01")]')
    check "…posted once, members see the text exactly as written" "$(jq -r '"\(length) \(.[0].shown)"' <<<"$P")" "1 $TXT"
    check "…every reserved character was escaped" "$(jq -r '.[0].unescaped | length' <<<"$P")" "0"
    check "…public, on the main feed" "$(jq -r '.[0].visibility' <<<"$P")" "PUBLIC"
    check "and as a Company Page" "$(jq -r .status <<<"$JO") $(lisent | jq -r '[.posts[] | select(.author == "urn:li:organization:1001")] | length')" "published 1"
    check "LinkedIn's daily limit reached: waits, no attempt used" "$(jq -r '"\(.status) \(.attempts) \(.lastError.code)"' <<<"$JB")" "retrying 0 rate_limited"
    check "…until the hour LinkedIn asked for" "$(jq -r '.runAt | sub("\\.[0-9]+Z$";"Z") | fromdate - now | . > 3000' <<<"$JB")" "true"
    check "connection cut after posting → a person checks, not sent again" "$(jq -r '"\(.status) \(.attempts)"' <<<"$JD")" "needs_verification 1"
    check "…LinkedIn got it exactly once" "$(lisent | jq '[.posts[] | select(.author == "urn:li:organization:1004")] | length')" "1"
    curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$PL/cancel

    # --- the same text again: LinkedIn refuses duplicates ---
    D2=$(metadraft "Smoke LinkedIn dup $RANDOM" "$TXT" '["linkedin"]' '[]' '{}' '[]')
    R=$(publish $DIR/owner "$D2" "[\"$LIOK\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
    R=$(waitfor $(jq -r .post.id <<<"$R") "$settled" 60)
    JU=$(jobof "$R" "$LIOK")
    check "a duplicate LinkedIn refuses → failed, not retried" "$(jq -r '"\(.status) \(.attempts) \(.lastError.code)"' <<<"$JU")" "failed 1 duplicate"
    has "…linking to the post already there" "$(jq -r .lastError.message <<<"$JU")" "linkedin.com/feed/update/urn:li:share:"

    # --- two photos with alt text, to a Page and a slow Page ---
    if [ -n "${PID:-}" ]; then
      MEDIA=$(jq -n --arg a "$PID" '[{id:"7a1c2a3e-1b2c-4d5e-8f90-123456789abc",assetId:$a,type:"image",mimeType:"image/jpeg",width:1080,height:1920,altText:"Ginger chai on a rainy window ledge",decorative:false,order:0,caption:"",title:"",description:""},{id:"7b1c2a3e-1b2c-4d5e-8f90-123456789abc",assetId:$a,type:"image",mimeType:"image/jpeg",width:1080,height:1920,altText:"The same chai, closer",decorative:false,order:1,caption:"",title:"",description:""}]')
      D=$(metadraft "Smoke LinkedIn photos $RANDOM" "Two views of the monsoon special $RANDOM." '["linkedin"]' "$MEDIA" '{}' '[]')
      R=$(publish $DIR/owner "$D" "[\"$LIOK\",\"$LISLOW\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
      PI=$(jq -r .post.id <<<"$R")
      [ "$PI" != "null" ] || echo "    response: ${R:0:600}"
      R=$(waitfor $PI "$settled" 120)
      check "LinkedIn photos published on a Page" "$(jq -r .status <<<"$(jobof "$R" "$LIOK")")" "published"
      P=$(lisent | jq -c '[.posts[] | select(.author == "urn:li:organization:1001" and .kind == "multi_image")][0]')
      check "…as one multi-image post, with each photo's alt text" "$(jq -r '[.content.multiImage.images[].altText] | join(" | ")' <<<"$P")" "Ginger chai on a rainy window ledge | The same chai, closer"
      check "…uploaded as JPEGs" "$(lisent | jq -r '[.images[] | select(.owner == "urn:li:organization:1001" and .type == "image/jpeg" and .bytes > 1000)] | length')" "2"
      check "slow image processing: waited, then published in one attempt" "$(jq -r '"\(.status) \(.attempts)"' <<<"$(jobof "$R" "$LISLOW")")" "published 1"
    else
      echo "  skip  photo posts (need the Phase 3 photo from the Docker stack)"
    fi

    # --- a video, sent in parts ---
    if [ -n "${VIDA:-}" ]; then
      MEDIA=$(jq -n --arg v "$VIDA" '[{id:"7c1c2a3e-1b2c-4d5e-8f90-123456789abc",assetId:$v,type:"video",mimeType:"video/mp4",width:640,height:360,durationSec:4,order:0,caption:"",title:"",description:"",burnInCaptions:false,captions:[]}]')
      D=$(metadraft "Monsoon chai video $RANDOM" "Brewed slow $RANDOM." '["linkedin"]' "$MEDIA" '{}' '[]')
      R=$(publish $DIR/owner "$D" "[\"$LIOK\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
      PV=$(jq -r .post.id <<<"$R")
      [ "$PV" != "null" ] || echo "    response: ${R:0:600}"
      R=$(waitfor $PV "$settled" 180)
      check "LinkedIn video published" "$(jq -r '"\(.status) \(.attempts)"' <<<"$(jobof "$R" "$LIOK")")" "published 1"
      V=$(lisent | jq -c '[.videos[] | select(.owner == "urn:li:organization:1001")][0]')
      check "…sent in the parts LinkedIn asked for, all of them" "$(jq -r '"\(.parts > 1) \(.parts == .uploaded) \(.status)"' <<<"$V")" "true true AVAILABLE"
      check "…posted with the post's title" "$(lisent | jq -r '[.posts[] | select(.kind == "video")][0].content.media.title' | grep -c '^Monsoon chai video')" "1"
    else
      echo "  skip  video posts (need the Phase 3 video from the Docker stack)"
    fi

    # --- a link: PostHub reads the page for the card (LinkedIn doesn't) ---
    D=$(curl -s -b $DIR/owner "${J[@]}" -d '{}' $BASE/api/drafts)
    DL=$(jq -r .draft.id <<<"$D")
    PKG=$(jq -n --arg b "Our new menu is up $RANDOM." '{schemaVersion:1,core:{topic:"Menu",language:"en",tone:"",audience:"",canonicalUrl:"https://example.com/"},text:{title:"The monsoon menu",subtitle:"",shortSummary:"",body:$b,callToAction:""},seo:{metaDescription:"",slug:"",primaryKeyword:"",keywords:[]},taxonomy:{tags:[],hashtags:[],category:"",topics:[]},media:[],disclosure:{aiGenerated:false,sponsored:false,madeForKids:false},platformOverrides:{},localizations:{},provenance:{}}')
    curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PUT -d "$(jq -n --argjson p "$PKG" --argjson v "$(jq -r .draft.version <<<"$D")" '{package:$p,platforms:["linkedin"],version:$v}')" $BASE/api/drafts/$DL
    R=$(publish $DIR/owner "$DL" "[\"$LIME\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
    R=$(waitfor $(jq -r .post.id <<<"$R") "$settled" 60)
    check "LinkedIn link post published" "$(jq -r .status <<<"$(jobof "$R" "$LIME")")" "published"
    A=$(lisent | jq -c '[.posts[] | select(.kind == "article")][0].content.article')
    has "…as a link card, through a short link" "$(jq -r .source <<<"$A")" "^$BASE/l/"
    has "…that leads to the page" "$(dest "$(jq -r .source <<<"$A")")" "^https://example.com/"
    check "…titled from the page, or the post's title if it couldn't be read" "$(jq -r .title <<<"$A" | grep -cE '^(Example Domain|The monsoon menu)$')" "1"

    # --- LinkedIn ends the member's access ---
    docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
    curl -s -o /dev/null -X POST -d '{"member":"aSmoke01"}' $FAKE_LI/revoke
    R=$(curl -s -b $DIR/owner "${J[@]}" -X POST $BASE/api/accounts/$LIME/verify)
    check "Check now after LinkedIn ended access: marked broken" "$(jq -r .account.status <<<"$R")" "error"
    has "…asks to reconnect" "$(jq -r .account.statusReason <<<"$R")" "Reconnect"
    lipick "$(pendof "$(lisignin $DIR/owner aSmoke01)")" '[{"kind":"person","externalId":"aSmoke01"}]' >/dev/null
    check "…signing in again fixes it" "$(curl -s -b $DIR/owner $BASE/api/accounts/$LIME | jq -r .account.status)" "active"

    if [ "$BASE" = "http://localhost:3000" ]; then
      check "LinkedIn tokens never reach the logs" "$( (docker logs posthub-web-1; docker logs posthub-worker-1) 2>&1 | grep -c 'AQV[A-Za-z0-9]\{20\}\|AQX[A-Za-z0-9]\{20\}')" "0"
    fi
  fi
fi

echo "Telegram group members (Phase 10; fake Telegram, app started with TELEGRAM_MTPROTO_FAKE_BASE pointing at it)"
docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
membersof() { curl -s -b ${3:-$DIR/owner} "$BASE/api/accounts/$1/members${2:+?$2}"; }
readmembers() { curl -s -b ${2:-$DIR/owner} "${J[@]}" -X POST "$BASE/api/accounts/$1/members"; }
waitread() { # accountId → the list once the read has finished or failed
  local R; for i in $(seq 1 30); do R=$(membersof $1); [ "$(jq -r '.state.status' <<<"$R")" != "reading" ] && break; sleep 1; done; echo "$R"
}
if ! curl -s -o /dev/null "$FAKE_TG/sent"; then
  echo "  skip  fake Telegram server not running on :11600"
elif [ "$(code "$FAKE_TG/member-reads")" != "200" ]; then
  echo "  skip  the fake Telegram server is too old for member lists: restart it"
else
  S=$RANDOM
  GOK=$(idof "$(tgconnect "$TGTOKEN" "@group_kulhad_$S")")
  GBIG=$(idof "$(tgconnect "$TGTOKEN" "@groupbig_$S")")
  GNA=$(idof "$(tgconnect "$TGTOKEN" "@groupnotadmin_$S")")
  GFL=$(idof "$(tgconnect "$TGTOKEN" "@groupflood_$S")")
  GBASIC=$(idof "$(tgconnect "$TGTOKEN" "@basicgroup_family_$S")")
  GCH=$(idof "$(tgconnect "$TGTOKEN" "@smoke_members_channel_$S")")
  R=$(membersof $GOK)
  if [ "$(jq -r '.error.code // empty' <<<"$R")" != "" ] || [ ${#GOK} -ne 24 ]; then
    echo "  skip  couldn't connect the fake groups: ${R:0:200}"
  else
    check "a group that was never read has an empty list" "$(jq -r '"\(.members | length) \(.state)"' <<<"$R")" "0 null"
    check "an editor can't see a group's members" "$(code -b $DIR/ed "$BASE/api/accounts/$GOK/members")" "403"
    check "…or read them" "$(code -b $DIR/ed "${J[@]}" -X POST "$BASE/api/accounts/$GOK/members")" "403"
    has "…and the page says why" "$(curl -s -b $DIR/ed "$BASE/accounts/$GOK/members")" "Only workspace owners can see a group"
    if [ -f $DIR/other ]; then
      check "another workspace can't see them" "$(code -b $DIR/other "$BASE/api/accounts/$GOK/members")" "404"
    fi
    has "a channel has no member list" "$(readmembers $GCH)" "only for Telegram groups"
    R=$(readmembers $GOK)
    if grep -q "aren’t set up" <<<"$R"; then
      echo "  skip  the app isn't reading members from the fake (set TELEGRAM_MTPROTO_FAKE_BASE=http://host.docker.internal:11600)"
    else
      check "Read members starts a read" "$(jq -r .started <<<"$R")" "true"
      R=$(waitread $GOK)
      check "…the whole group is listed: 12 people and the bot" "$(jq -r '"\(.state.status) \(.state.count) \(.matching)"' <<<"$R")" "done 13 13"
      check "…owner first, then admins (the bot is one)" "$(jq -r '[.members[0:4][] | .role] | join(",")' <<<"$R")" "creator,admin,admin,admin"
      check "…roles counted" "$(jq -c .roles <<<"$R")" '{"creator":1,"admin":3,"member":9,"restricted":0}'
      check "…the bot is marked as a bot" "$(jq -r '[.members[] | select(.isBot)] | length' <<<"$R")" "1"
      check "…a deleted account is named as one" "$(jq -r '[.members[] | select(.isDeleted)][0].name' <<<"$R")" "Deleted account"
      check "…phone numbers only where Telegram showed them" "$(jq -r '[.members[] | select(.phone != null)] | length' <<<"$R")" "2"
      check "search by @username" "$(jq -r '.members | map(.username) | join(",")' <<<"$(membersof $GOK 'q=%40diya_gill1')")" "diya_gill1"
      check "search by ID" "$(jq -r '.matching' <<<"$(membersof $GOK 'q=5000007919')")" "1"
      check "filter: admins" "$(jq -r '.matching' <<<"$(membersof $GOK 'role=admin')")" "3"
      hasnt "no bot token in the answer" "$R" "AAHsmokeTOKEN"
      has "the members page lists them" "$(curl -s -b $DIR/owner "$BASE/accounts/$GOK/members")" "Diya Gill"
      has "the group's page links to them" "$(curl -s -b $DIR/owner "$BASE/accounts/$GOK")" "13 members"

      readmembers $GBIG >/dev/null
      R=$(waitread $GBIG)
      check "a big group is read in pages of 200: all 451" "$(jq -r '"\(.state.count) \(.pages)"' <<<"$R")" "451 10"
      check "…page 10 holds the last one" "$(jq -r '.members | length' <<<"$(membersof $GBIG 'page=10')")" "1"
      check "…Telegram was asked page by page" "$(curl -s $FAKE_TG/member-reads | jq -r --arg n "groupbig_$S" '.[$n]')" "4"

      readmembers $GBASIC >/dev/null
      check "a basic group (not a supergroup) works too" "$(jq -r '"\(.state.status) \(.state.count)"' <<<"$(waitread $GBASIC)")" "done 13"

      readmembers $GNA >/dev/null
      R=$(waitread $GNA)
      check "a group where the bot is only a member: refused" "$(jq -r '"\(.state.status) \(.members | length)"' <<<"$R")" "failed 0"
      has "…saying to make it an admin" "$(jq -r .state.error <<<"$R")" "isn’t an admin of this group"
      check "…and Telegram was never asked for its members" "$(curl -s $FAKE_TG/member-reads | jq -r --arg n "groupnotadmin_$S" '.[$n] // 0')" "0"

      # The reads above used up the 6-per-10-minutes limit; clear it so Telegram's own wait is what's tested.
      docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
      readmembers $GFL >/dev/null
      R=$(waitread $GFL)
      has "Telegram's flood wait: the read fails, saying how long" "$(jq -r .state.error <<<"$R")" "wait 2 minutes"
      has "…and a new read waits until then" "$(readmembers $GFL)" "asked to wait"

      # Read again: the list is replaced as a whole, the old one stays until the new one is done.
      readmembers $GOK >/dev/null
      R=$(waitread $GOK)
      check "reading again replaces the list (no duplicates)" "$(jq -r '"\(.state.count) \(.matching)"' <<<"$R")" "13 13"
      # (A variable: macOS's bash 3.2 brace-expands {a,b} inside a nested command substitution.)
      AQ="JSON.stringify(db.auditlogs.find({action:'members.read', targetId:'$GOK'}).toArray().map(a=>Object.keys(a.meta).sort().join('+')))"
      check "each read is in the audit log, with counts only" "$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval "$AQ")" '["count+total","count+total"]'

      curl -s -o /dev/null -b $DIR/owner -H "origin: $BASE" -X DELETE "$BASE/api/accounts/$GOK"
      check "disconnecting the group deletes its member list" "$(docker exec posthub-mongo-1 mongosh posthub --quiet --eval "db.telegrammembers.countDocuments({accountId:ObjectId('$GOK')})")" "0"
    fi
    for a in $GBIG $GNA $GFL $GBASIC $GCH; do curl -s -o /dev/null -b $DIR/owner -H "origin: $BASE" -X DELETE "$BASE/api/accounts/$a"; done
  fi
fi

echo "Analytics (Phase 11; fake Telegram, plus whichever fake platforms above ran; restarts the worker once so its follower round runs)"
docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null
mq() { docker exec posthub-mongo-1 mongosh posthub --quiet --eval "$1"; }
statsof() { curl -s -b ${2:-$DIR/owner} "$BASE/api/posts/$1/stats"; }
refresh() { curl -s -b ${2:-$DIR/owner} "${J[@]}" -X POST "$BASE/api/posts/$1/stats"; }
tile() { grep -o "$2</dt><dd[^>]*>[^<]*" <<<"$1" | head -1 | sed 's/.*>//'; } # page label → the KPI tile's value
handdraft() { # title body → a Telegram draft whose text was typed by hand (links in AI text nobody gave are blocked)
  local ID PK V
  ID=$(newdraft "$1" "$2")
  V=$(curl -s -b $DIR/owner $BASE/api/drafts/$ID | jq -r .draft.version)
  PK=$(curl -s -b $DIR/owner $BASE/api/drafts/$ID | jq -c '.draft.package | .provenance = {"/text/body":{"source":"manual","updatedAt":"2026-12-01T00:00:00Z"}}')
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PUT -d "$(jq -n --argjson p "$PK" --argjson v "$V" '{package:$p,platforms:["telegram"],version:$v}')" $BASE/api/drafts/$ID
  echo "$ID"
}
HUMAN="Mozilla/5.0 (Macintosh; smoke) Safari/605.1.15"

check "an unknown short link is 404" "$(code $BASE/l/Zz9Zz9Z)" "404"
check "…and so is something that isn't a code" "$(code "$BASE/l/abc")" "404"
has "…with a page that says so" "$(curl -s $BASE/l/Zz9Zz9Z)" "link doesn"
check "Analytics needs a sign-in" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' $BASE/analytics)" "307 $BASE/sign-in"
check "…and so does the report" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' $BASE/reports/analytics)" "307 $BASE/sign-in"
check "…and a post's numbers" "$(code $BASE/api/posts/000000000000000000000000/stats)" "401"
check "the Analytics page renders" "$(code -b $DIR/owner $BASE/analytics)" "200"
check "…for every period" "$(for q in 'period=7d' 'period=90d' 'period=month' 'period=month&month=2026-11' 'period=nonsense'; do code -b $DIR/owner "$BASE/analytics?$q"; echo; done | sort -u)" "200"
check "…and for an editor" "$(code -b $DIR/ed $BASE/analytics)" "200"
has "the sidebar links to it" "$(curl -s -b $DIR/owner $BASE/calendar)" 'href="/analytics"'
has "the report renders, ready to save as PDF" "$(curl -s -b $DIR/owner "$BASE/reports/analytics?period=7d")" "Download PDF"
check "an unknown post has no numbers" "$(code -b $DIR/owner $BASE/api/posts/000000000000000000000000/stats)" "404"
check "…nor a malformed id" "$(code -b $DIR/owner $BASE/api/posts/nope/stats)" "404"
R=$(curl -s -b $DIR/owner "${J[@]}" -X PATCH -d '{"shortLinks":{"enabled":true,"platforms":{"telegram":true,"facebook":true,"instagram":false,"linkedin":true,"youtube":true,"whatsapp":true,"medium":true}}}' $BASE/api/workspace)
check "short links: on everywhere but Instagram" "$(jq -c '[.workspace.settings.shortLinks.enabled, .workspace.settings.shortLinks.platforms.instagram, .workspace.settings.shortLinks.platforms.telegram]' <<<"$R")" "[true,false,true]"
check "…only an owner can change that" "$(code -b $DIR/ed "${J[@]}" -X PATCH -d '{"shortLinks":{"enabled":false,"platforms":{"telegram":true,"facebook":true,"instagram":false,"linkedin":true,"youtube":true,"whatsapp":true,"medium":true}}}' $BASE/api/workspace)" "403"

if ! curl -s -o /dev/null "$FAKE_TG/sent"; then
  echo "  skip  fake Telegram server not running on :11600"
else
  S=$RANDOM
  TGA=$(idof "$(tgconnect "$TGTOKEN" "@stats_chai_$S")")
  D=$(handdraft "Stats smoke $S" "The monsoon menu: https://example.org/menu-$S")
  R=$(publish $DIR/owner "$D" "[\"$TGA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")
  PS=$(jq -r .post.id <<<"$R")
  R=$(waitfor $PS '.post.status == "published"' 30)
  check "a post goes out" "$(jq -r .post.status <<<"$R")" "published"
  R=$(statsof $PS)
  check "…with a stats record waiting for its first read" "$(jq -r '.stats | map("\(.platform) \(.status)") | join(",")' <<<"$R")" "telegram pending"
  check "…an hour after it went out" "$(jq -r '((.stats[0].nextFetchAt | sub("\\.[0-9]+Z$"; "Z") | fromdate) - now) / 60 | floor | . >= 58 and . <= 60' <<<"$R")" "true"

  T=$(curl -s "$FAKE_TG/sent?chat=stats_chai_$S" | jq -r '[.[] | select(.test | not)] | last | .text')
  SL=$(grep -o "$BASE/l/[A-Za-z0-9]*" <<<"$T" | head -1)
  check "its link went out as a short link" "$(grep -c "^$BASE/l/[A-Za-z0-9]\{7\}$" <<<"$SL")" "1"
  H=$(curl -s -D - -o /dev/null -A "$HUMAN" "$SL")
  check "…which sends people on to the page" "$(head -1 <<<"$H" | cut -d' ' -f2) $(grep -i '^location:' <<<"$H" | tr -d '\r' | cut -d' ' -f2)" "302 https://example.org/menu-$S"
  has "…isn't cached" "$H" "no-store"
  has "…and isn't indexed" "$H" "noindex"
  curl -s -o /dev/null -A "$HUMAN" "$SL"                                  # a second person
  curl -s -o /dev/null -A "TelegramBot (like TwitterBot)" "$SL"           # Telegram's link preview
  curl -s -o /dev/null -A "$HUMAN" -H "sec-purpose: prefetch" "$SL"       # a browser prefetch
  curl -s -o /dev/null -I -A "$HUMAN" "$SL"                               # a HEAD
  curl -s -o /dev/null "$SL"                                              # curl
  check "two clicks counted (not the preview bot, the prefetch, the HEAD or curl)" "$(jq -r '.stats[0].linkClicks' <<<"$(statsof $PS)")" "2"
  KQ="JSON.stringify(Object.keys(db.linkclickdays.find({}, {_id:0, __v:0}).sort({_id:-1}).limit(1).toArray()[0]).sort())"
  check "…stored as a count per day: no IPs, no browsers" "$(mq "$KQ")" '["accountId","count","day","linkId","platform","postId","workspaceId"]'

  check "Refresh queues the post's read" "$(jq -r .queued <<<"$(refresh $PS)")" "1"
  check "…an editor may refresh too" "$(code -b $DIR/ed "${J[@]}" -X POST $BASE/api/posts/$PS/stats)" "200"
  if [ -f $DIR/other ]; then
    check "another workspace can't see the numbers" "$(code -b $DIR/other $BASE/api/posts/$PS/stats)" "404"
    check "…or refresh them" "$(code -b $DIR/other "${J[@]}" -X POST $BASE/api/posts/$PS/stats)" "404"
  fi
  # Every post this run published is refreshed too, so each platform's reader runs against its fake.
  # (Variables: macOS's bash 3.2 brace-expands {a,b} inside a nested command substitution.)
  Q="db.poststats.distinct('postId',{createdAt:{\$gte:ISODate('$START')}}).map(String).join(' ')"
  N=0
  for p in $(mq "$Q"); do
    [ "$p" = "$PS" ] && continue
    N=$((N+1)); [ $((N % 5)) -eq 0 ] && docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:stats-refresh*' | xargs -r redis-cli del" >/dev/null
    refresh $p >/dev/null
  done
  docker exec posthub-redis-1 sh -c "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del" >/dev/null

  # Follower counts are read once a day per account, checked hourly from 45 s after the worker
  # starts: restart it so that round runs now (its hourly lock cleared). Its post round (every
  # minute) reads the refreshes.
  docker exec posthub-redis-1 redis-cli del followers:lock >/dev/null
  docker restart posthub-worker-1 >/dev/null
  FQ="(db.accountstats.findOne({accountId:ObjectId('$TGA')}) || {}).followers ?? ''"
  DUE="db.poststats.countDocuments({createdAt:{\$gte:ISODate('$START')}, nextFetchAt:{\$lte:new Date()}})"
  F=""; for i in $(seq 1 120); do
    [ -z "$F" ] && F=$(mq "$FQ")
    if [ -n "$F" ] && [ "$(mq "$DUE")" = "0" ] && [ "$(docker exec posthub-redis-1 redis-cli exists stats:lock)" = "0" ]; then break; fi
    sleep 1
  done
  R=$(statsof $PS)
  check "the worker read the post's numbers" "$(jq -r '.stats[0].status' <<<"$R")" "ok"
  check "…views, forwards and reactions from the channel" "$(jq -r '.stats[0].metrics | "\(.views > 40) \(.forwards >= 1) \(.reactions >= 1)"' <<<"$R")" "true true true"
  check "…and set its next read" "$(jq -r '.stats[0].nextFetchAt != null and .stats[0].fetchedAt != null' <<<"$R")" "true"
  check "the follower round counted the channel's subscribers" "$([ "${F:-0}" -ge 1200 ] 2>/dev/null && echo yes)" "yes"

  SUMQ="JSON.stringify(db.poststats.aggregate([{\$match:{createdAt:{\$gte:ISODate('$START')}}},{\$group:{_id:'\$platform',s:{\$push:'\$status'},crash:{\$sum:{\$cond:[{\$regexMatch:{input:{\$ifNull:['\$note','']},regex:'Something went wrong'}},1,0]}}}}]).toArray())"
  SUM=$(mq "$SUMQ")
  echo "        stats read this run: $(jq -r 'map("\(._id) " + (.s | group_by(.) | map("\(.[0])×\(length)") | join("/"))) | join(", ")' <<<"$SUM")"
  check "no platform's read crashed" "$(jq -r 'map(.crash) | add' <<<"$SUM")" "0"
  for pl in telegram facebook instagram linkedin whatsapp youtube; do
    n=$(jq -r --arg p "$pl" 'map(select(._id == $p))[0].s // [] | length' <<<"$SUM")
    [ "$n" = "0" ] && continue
    okn=$(jq -r --arg p "$pl" 'map(select(._id == $p))[0].s | map(select(. == "ok" or . == "partial")) | length' <<<"$SUM")
    if [ "$pl" = "youtube" ] && [ "$okn" = "0" ] && [ "$(jq -r 'map(select(._id == "youtube"))[0].s | all(. == "pending")' <<<"$SUM")" = "true" ]; then
      echo "  skip  YouTube numbers wait while uploads use most of today's quota"; continue
    fi
    check "…$pl numbers read" "$([ "$okn" -ge 1 ] && echo yes)" "yes"
  done

  P=$(curl -s -b $DIR/owner $BASE/posts/$PS)
  has "the post's page shows its results" "$P" ">Results<"
  has "…with a Refresh button" "$P" ">Refresh<"
  P=$(curl -s -b $DIR/owner $BASE/accounts/$TGA)
  has "the channel's page shows its subscribers" "$P" ">Subscribers<"
  has "…today's count" "$P" "title=\"$(printf "%d,%03d" $((F / 1000)) $((F % 1000)))\""
  P=$(curl -s -b $DIR/owner "$BASE/analytics?period=7d&accountId=$TGA")
  check "Analytics for the channel: 1 post" "$(tile "$P" "Posts")" "1"
  check "…2 link clicks" "$(tile "$P" "Link clicks")" "2"
  check "…its views" "$(tile "$P" "Views")" "$(jq -r '.stats[0].metrics.views' <<<"$R")"
  check "…and its subscribers" "$(tile "$P" "Followers")" "$(printf "%d,%03d" $((F / 1000)) $((F % 1000)))"
  has "…its post in the top posts" "$P" "Stats smoke $S"
  P=$(curl -s -b $DIR/owner "$BASE/reports/analytics?period=7d&accountId=$TGA")
  check "the report shows the same numbers" "$(tile "$P" "Link clicks") $(tile "$P" "Posts")" "2 1"
  has "…and says what it covers" "$P" "Telegram"

  # The workspace's short-link switches.
  SLOFF='{"shortLinks":{"enabled":false,"platforms":{"telegram":true,"facebook":true,"instagram":false,"linkedin":true,"youtube":true,"whatsapp":true,"medium":true}}}'
  SLTG='{"shortLinks":{"enabled":true,"platforms":{"telegram":false,"facebook":true,"instagram":false,"linkedin":true,"youtube":true,"whatsapp":true,"medium":true}}}'
  SLON='{"shortLinks":{"enabled":true,"platforms":{"telegram":true,"facebook":true,"instagram":false,"linkedin":true,"youtube":true,"whatsapp":true,"medium":true}}}'
  for c in "$SLOFF:off for the workspace" "$SLTG:off for Telegram"; do
    curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d "${c%%:off*}" $BASE/api/workspace
    D=$(handdraft "Plain link $S" "See https://example.org/plain-$S-$RANDOM")
    PP=$(jq -r .post.id <<<"$(publish $DIR/owner "$D" "[\"$TGA\"]" "$NOW" "$(uuidgen | tr A-Z a-z)")")
    waitfor $PP '.post.status == "published"' 30 >/dev/null
    T=$(curl -s "$FAKE_TG/sent?chat=stats_chai_$S" | jq -r '[.[] | select(.test | not)] | last | .text')
    has "short links $(sed 's/.*:off/off/' <<<"$c"): the link goes out as it is" "$T" "href=\"https://example.org/plain-$S"
  done
  curl -s -o /dev/null -b $DIR/owner "${J[@]}" -X PATCH -d "$SLON" $BASE/api/workspace

  # Refresh is limited to 6 an hour per person (the counters were cleared above).
  for i in 1 2 3 4 5 6; do refresh $PS >/dev/null; done
  check "a 7th Refresh within the hour is refused" "$(code -b $DIR/owner "${J[@]}" -X POST $BASE/api/posts/$PS/stats)" "429"

  # Disconnecting keeps what was measured.
  curl -s -o /dev/null -b $DIR/owner -H "origin: $BASE" -X DELETE "$BASE/api/accounts/$TGA"
  check "after disconnecting, the post's numbers stay" "$(jq -r '.stats | map("\(.status) \(.linkClicks)") | join(",")' <<<"$(statsof $PS)")" "ok 2"
  check "…and its short link still works" "$(dest "$SL")" "https://example.org/menu-$S"
fi

echo "Rate limiting"
LAST=""; for i in $(seq 1 11); do LAST=$(curl -s -c $DIR/rl -b $DIR/rl "$BASE/api/auth/csrf" >/dev/null; signin $DIR/rl "ratelimit-$$@example.com" "wrong"); done
R=$(curl -s -c $DIR/rl2 -b $DIR/rl2 "$BASE/api/auth/csrf" | sed -E 's/.*"csrfToken":"([^"]+)".*/\1/' | xargs -I{} curl -s -b $DIR/rl2 -X POST "$BASE/api/auth/callback/credentials" --data-urlencode "csrfToken={}" --data-urlencode "login=ratelimit-$$@example.com" --data-urlencode "password=wrong" --data-urlencode "json=true")
has "11th+ sign-in attempt for one email is rate limited" "$R" "Too%20many%20attempts"

echo
echo "$PASS passed, $FAIL failed"
rm -rf "$DIR"
[ $FAIL -eq 0 ]
