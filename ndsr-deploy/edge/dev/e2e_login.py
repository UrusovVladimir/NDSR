#!/usr/bin/env python3
"""DEV: сквозная проверка входа в портал через NPM + Authentik без браузера.

Проходит тот же путь, что браузер: портал → редирект на Authentik → поток
входа (логин, пароль, TOTP; если TOTP не настроен — настраивает и запоминает
секрет) → callback outpost → портал. Затем проверяет, что видит бэкенд.

  python3 dev/e2e_login.py --user test-user --password-file <file> \
      [--base ndsr.localhost:18443] [--ca dev/state/certs/ndsr-dev-ca.crt]

Печатает итог по шагам; код выхода 0 — вход успешен и бэкенд узнал пользователя.
Только для проверки dev-стенда (секреты TOTP складываются в dev/state/).
"""
import argparse, base64, hashlib, hmac, json, os, re, struct, sys, time
from urllib.parse import urlparse, parse_qs, urlencode

import requests

ap = argparse.ArgumentParser()
ap.add_argument("--user", required=True)
ap.add_argument("--password-file", required=True)
ap.add_argument("--base", default="ndsr.localhost:18443")
ap.add_argument("--auth", default=None, help="auth host:port (default auth.<base>)")
ap.add_argument("--ca", default=os.path.join(os.path.dirname(__file__), "state/certs/ndsr-dev-ca.crt"))
ap.add_argument("--path", default="/api/auth/me", help="what to request on the portal after login")
ap.add_argument("--wrong-password", action="store_true", help="try a wrong password (brute-force check)")
args = ap.parse_args()

PORTAL = f"https://{args.base}"
AUTH = f"https://{args.auth or 'auth.' + args.base}"
password = open(args.password_file).read().strip()
if args.wrong_password:
    password += "-wrong"
secrets_dir = os.path.join(os.path.dirname(__file__), "state", "totp")
os.makedirs(secrets_dir, exist_ok=True)
secret_file = os.path.join(secrets_dir, f"{args.user}.secret")

s = requests.Session()
s.verify = args.ca


def totp(secret_b32, t=None):
    key = base64.b32decode(secret_b32.upper() + "=" * (-len(secret_b32) % 8))
    counter = int((t or time.time()) // 30)
    h = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    o = h[-1] & 0x0F
    code = (struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


def step(msg):
    print(f"• {msg}")


def run_flow(slug, query):
    """Выполняет поток Authentik через API executor до редиректа."""
    url = f"{AUTH}/api/v3/flows/executor/{slug}/?{urlencode({'query': query})}"
    csrf = lambda: {"X-authentik-CSRF": s.cookies.get("authentik_csrf", domain=None) or ""}
    ch = s.get(url, headers=csrf()).json()
    for _ in range(15):
        comp = ch.get("component")
        if comp == "xak-flow-redirect":
            return ch["to"]
        if comp == "ak-stage-access-denied":
            raise SystemExit(f"✗ access denied: {ch.get('error_message')}")
        if comp == "ak-stage-identification":
            step(f"{slug}: identification")
            body = {"component": comp, "uid_field": args.user}
            if ch.get("password_fields"):
                body["password"] = password
        elif comp == "ak-stage-password":
            step(f"{slug}: password")
            body = {"component": comp, "password": password}
        elif comp == "ak-stage-authenticator-validate":
            if ch.get("configuration_stages"):
                totp_stage = next(st for st in ch["configuration_stages"] if "totp" in st.get("meta_model_name", ""))
                step(f"{slug}: MFA not configured → choose TOTP setup")
                body = {"component": comp, "selected_stage": totp_stage["pk"]}
            else:
                if not os.path.exists(secret_file):
                    raise SystemExit("✗ MFA required but TOTP secret for this user is unknown")
                step(f"{slug}: MFA → TOTP code")
                body = {"component": comp, "code": totp(open(secret_file).read().strip())}
        elif comp == "ak-stage-authenticator-totp":
            secret = parse_qs(urlparse(ch["config_url"]).query)["secret"][0]
            open(secret_file, "w").write(secret)
            os.chmod(secret_file, 0o600)
            step(f"{slug}: TOTP setup (secret saved to dev/state/totp/)")
            body = {"component": comp, "code": totp(secret)}
        elif comp == "ak-stage-consent":
            body = {"component": comp, "token": ch.get("token")}
        else:
            raise SystemExit(f"✗ unexpected stage {comp}: {json.dumps(ch)[:400]}")
        r = s.post(url, json=body, headers=csrf())
        ch = r.json()
        if ch.get("response_errors"):
            raise SystemExit(f"✗ {comp}: {ch['response_errors']}")
    raise SystemExit("✗ flow did not finish")


def follow(url):
    """Идём по редиректам; страницы потоков /if/flow/<slug>/ выполняем через API."""
    for _ in range(25):
        if url.startswith("/"):
            url = AUTH + url
        r = s.get(url, allow_redirects=False)
        m = re.match(r"^https://[^/]+/if/flow/([^/]+)/\??(.*)$", url)
        if m and r.status_code == 200:
            url = run_flow(m.group(1), m.group(2))
            continue
        if r.status_code in (301, 302, 303, 307, 308):
            url = r.headers["Location"]
            if url.startswith("/") and not url.startswith("//"):
                url = f"{urlparse(r.url).scheme}://{urlparse(r.url).netloc}{url}"
            continue
        return r
    raise SystemExit("✗ too many redirects")


step(f"GET {PORTAL}{args.path} without session")
r = s.get(PORTAL + args.path, allow_redirects=False)
assert r.status_code == 302 and r.headers["Location"].startswith(AUTH), (r.status_code, r.headers.get("Location"))
step(f"→ 302 to {r.headers['Location'][:80]}…")
final = follow(r.headers["Location"])
step(f"final: {final.status_code} {final.url}")
print(final.text[:2000])
if final.status_code != 200:
    sys.exit(1)
cookies = [c.name for c in s.cookies]
step(f"cookies: {', '.join(sorted(set(cookies)))}")


# ---------------------------------------------------------------- проверки
if os.environ.get("E2E_CHECKS"):
    import subprocess
    ok = True

    def check(name, cond, detail=""):
        global ok
        ok &= bool(cond)
        print(f"{'✓' if cond else '✗'} {name}{(' — ' + detail) if detail else ''}")

    # 1. Подделка личности заголовком через NPM: NPM перезаписывает X-authentik-*
    me = s.get(PORTAL + "/api/auth/me", headers={"X-authentik-username": "test-admin",
                                               "X-authentik-groups": "ndsr-admins"}).json()
    check("spoofed X-authentik-* via NPM ignored", me["userId"] == args.user and me["isAdmin"] == (args.user == "test-admin"),
          f"userId={me['userId']} isAdmin={me['isAdmin']}")

    # 2. Мимо NPM напрямую в бэкенд с поддельными заголовками
    direct = subprocess.run(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "http://127.0.0.1:3001/api/auth/me",
                             "-H", "X-authentik-username: test-admin", "-H", "X-authentik-groups: ndsr-admins"],
                            capture_output=True, text=True).stdout
    check("direct backend access with forged headers → 401", direct == "401", direct)

    # 3. Чужой Origin (CSRF / cross-site WebSocket)
    r = s.get(PORTAL + "/api/files", headers={"Origin": "https://evil.example"})
    check("foreign Origin on API → 403", r.status_code == 403, str(r.status_code))
    r = s.get(PORTAL + "/socket.io/?EIO=4&transport=polling", headers={"Origin": "https://evil.example"})
    check("foreign Origin on socket.io → rejected", r.status_code in (400, 403), str(r.status_code))
    r = s.get(PORTAL + "/socket.io/?EIO=4&transport=polling", headers={"Origin": PORTAL})
    check("own Origin on socket.io → handshake", r.status_code == 200 and r.text.startswith("0{"), f"{r.status_code} {r.text[:40]}")

    # 4. Устройство (веб роутера) — та же сессия на весь домен
    host = os.environ.get("E2E_DEVICE_HOST")
    if host:
        r = s.get(f"https://{host}/", allow_redirects=False, timeout=15)
        check(f"device host {host} with session → not redirected to login",
              not (r.status_code == 302 and "outpost.goauthentik.io" in r.headers.get("Location", "")), str(r.status_code))

    # 5. Echo-upstream (frontend временно указывает на whoami): что видит приложение
    if os.environ.get("E2E_ECHO"):
        r = s.get(PORTAL + "/whoami-check", headers={"X-authentik-username": "forged", "X-Forwarded-For": "6.6.6.6"})
        body = r.text
        hdr = lambda n: next((l.split(":", 1)[1].strip() for l in body.splitlines() if l.lower().startswith(n.lower() + ":")), "")
        check("upstream gets real X-authentik-username", hdr("X-Authentik-Username") == args.user, hdr("X-Authentik-Username"))
        check("upstream X-Forwarded-For not client-controlled", "6.6.6.6" not in hdr("X-Forwarded-For"), hdr("X-Forwarded-For"))
        check("authentik session cookie NOT passed upstream", "authentik_proxy" not in hdr("Cookie"), hdr("Cookie")[:120])

    # 6. Выход
    r = s.get(PORTAL + "/outpost.goauthentik.io/sign_out", allow_redirects=True)
    r = s.get(PORTAL + "/api/auth/me", allow_redirects=False)
    check("after sign_out → redirect to login", r.status_code == 302, str(r.status_code))
    sys.exit(0 if ok else 1)

# Cookie сессии для других проверок (socket.io-клиент на Node)
if os.environ.get("E2E_COOKIE_OUT"):
    jar = "; ".join(f"{c.name}={c.value}" for c in s.cookies if c.name.startswith("authentik_proxy"))
    with open(os.environ["E2E_COOKIE_OUT"], "w") as f:
        f.write(jar)
    os.chmod(os.environ["E2E_COOKIE_OUT"], 0o600)
