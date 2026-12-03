import hmac
import json
import os
import re
import secrets
import time
import warnings
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, abort, g, request, send_from_directory, session, url_for
from markdown_it import MarkdownIt
from PIL import Image, ImageOps, UnidentifiedImageError
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash

from store import MEDIA_DIR, connect, initialize


secret = os.environ.get("APP_SECRET", "")
if len(secret) < 32:
    raise RuntimeError("APP_SECRET must be at least 32 characters long")

app = Flask(__name__, static_folder=None)
SESSION_LIFETIME = timedelta(hours=12)
MIB = 1024 * 1024
UPLOAD_LIMITS = {"save_profile": 15, "create_project": 25, "update_project": 25}
MARKDOWN = MarkdownIt("js-default", {"html": False, "linkify": False, "breaks": True})
EMAIL_PATTERN = re.compile(r"[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+")
CONTACT_LABELS = {"github": "GitHub", "telegram": "Telegram", "email": "Email"}
CONTACT_HOSTS = {"github": {"github.com", "www.github.com"}, "telegram": {"t.me", "telegram.me"}}
Image.MAX_IMAGE_PIXELS = 24_000_000
app.config.update(
    SECRET_KEY=secret,
    MAX_CONTENT_LENGTH=64 * 1024,
    # Leave room for multipart data retained between Werkzeug's 64 KiB reads.
    MAX_FORM_MEMORY_SIZE=256 * 1024,
    MAX_FORM_PARTS=12,
    PERMANENT_SESSION_LIFETIME=SESSION_LIFETIME,
    SESSION_COOKIE_NAME="portfolio_session",
    SESSION_COOKIE_PATH="/api",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE") == "1",
    SESSION_REFRESH_EACH_REQUEST=False,
)

DUMMY_PASSWORD_HASH = generate_password_hash(secrets.token_urlsafe(24))


def setup_phrase(nonce):
    digest = hmac.digest(secret.encode(), f"portfolio-setup:{nonce}".encode(), "sha256").hex()
    return f"{digest[:8]}-{digest[8:16]}-{digest[16:24]}"


if nonce := initialize():
    app.logger.warning("Секретная фраза первого запуска: %s", setup_phrase(nonce))


def db():
    if "db" not in g:
        g.db = connect()
    return g.db


@app.teardown_appcontext
def close_db(_error):
    connection = g.pop("db", None)
    if connection is not None:
        connection.close()


def wants_english():
    return request.accept_languages.best_match(("ru", "en"), default="ru") == "en"


def tr(ru, en):
    return en if wants_english() else ru


@app.before_request
def prepare_request():
    if limit := UPLOAD_LIMITS.get(request.endpoint):
        request.max_content_length = (limit + 1) * MIB
    if request.url_rule is None or request.method not in {"POST", "PUT", "DELETE"}:
        return
    expected = session.get("csrf")
    supplied = request.headers.get("X-CSRF-Token", "")
    if not expected or not secrets.compare_digest(expected.encode(), supplied.encode()):
        abort(403, tr("Обновите страницу и повторите действие.", "Refresh the page and try again."))


@app.after_request
def disable_private_caching(response):
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(HTTPException)
def handle_http_error(error):
    if error.code == 413:
        limit = UPLOAD_LIMITS.get(request.endpoint)
        if limit:
            return {"error": tr(f"Размер файла должен быть до {limit} МБ.", f"The file must be {limit} MB or smaller.")}, 413
        return {"error": tr("Запрос слишком большой.", "The request is too large.")}, 413
    messages = {
        404: tr("Страница не найдена.", "Page not found."),
        405: tr("Действие недоступно.", "This action is unavailable."),
        500: tr("На сервере произошла ошибка.", "An error occurred on the server."),
    }
    return {"error": messages.get(error.code, error.description)}, error.code


def get_owner():
    return db().execute("SELECT * FROM owner WHERE id = 1").fetchone()


def current_owner():
    session_id = session.get("sid")
    if not session_id:
        return None
    return db().execute(
        "SELECT * FROM owner WHERE id = 1 AND EXISTS "
        "(SELECT 1 FROM sessions WHERE id = ? AND expires_at > ?)",
        (session_id, int(time.time())),
    ).fetchone()


def require_owner():
    owner = current_owner()
    if owner is None:
        abort(401, tr("Войдите в личный кабинет.", "Sign in to your dashboard."))
    return owner


def session_payload(authenticated, *, needs_setup=False):
    if "csrf" not in session:
        session["csrf"] = secrets.token_urlsafe(32)
    return {"authenticated": authenticated, "needs_setup": needs_setup, "csrf": session["csrf"]}


def text_field(fields, key, label, max_length, *, required=True, markdown=False):
    value = fields.get(key, "")
    if not isinstance(value, str):
        abort(400, tr(f"Проверьте поле «{label}».", f"Check the {label} field."))
    if not value.strip():
        if required:
            abort(400, tr(f"Заполните поле «{label}».", f"Fill in the {label} field."))
        return ""
    value = value.strip("\r\n") if markdown else value.strip()
    if len(value) > max_length:
        abort(400, tr(f"Поле «{label}» должно содержать до {max_length} символов.",
                      f"The {label} field must be {max_length} characters or fewer."))
    return value


def json_fields():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400, tr("Проверьте поля формы.", "Check the form fields."))
    return data


def create_session(connection):
    session_id = secrets.token_urlsafe(32)
    now = int(time.time())
    connection.execute("DELETE FROM sessions WHERE expires_at <= ? OR id = ?", (now, session.get("sid")))
    connection.execute(
        "INSERT INTO sessions (id, expires_at) VALUES (?, ?)",
        (session_id, now + int(SESSION_LIFETIME.total_seconds())),
    )
    return session_id


def signed_in(session_id):
    session.clear()
    session.permanent = True
    session["sid"] = session_id
    return session_payload(True)


def media_url(filename):
    return url_for("media", filename=filename) if filename else None


def profile_payload(owner, *, private=False):
    settings = json.loads(owner["contacts"])
    contacts = settings if private else {
        key: contact["value"] for key, contact in settings.items()
        if contact["visible"] and contact["value"]
    }
    return {
        "name": owner["name"],
        "bio": owner["bio"],
        "avatar": media_url(owner["avatar"]),
        "contacts": contacts,
    }


def valid_contact(key, value):
    if re.search(r"[\\\s\x00-\x1f\x7f]", value):
        return False
    if key == "email":
        return bool(EMAIL_PATTERN.fullmatch(value))
    try:
        url = urlsplit(value)
    except ValueError:
        return False
    return url.scheme == "https" and url.netloc.lower() in CONTACT_HOSTS[key] and bool(url.path.strip("/"))


def contact_settings(form, stored):
    settings = json.loads(stored)
    for key, label in CONTACT_LABELS.items():
        field = f"contact_{key}"
        if field not in form:
            continue
        visible = form.get(f"show_{key}") == "1"
        value = text_field(form, field, label, 254 if key == "email" else 512, required=visible)
        if value and not valid_contact(key, value):
            if key == "email":
                abort(400, tr("Укажите корректный публичный email.", "Enter a valid public email address."))
            abort(400, tr(f"Укажите HTTPS-ссылку на {label}.", f"Enter an HTTPS link to {label}."))
        settings[key] = {"value": value, "visible": visible}
    return json.dumps(settings)


def project_payload(project, *, details=False, public=False):
    fields = ("title", "tagline", "body") if details else ("title", "tagline")
    result = {
        "id": project["id"],
        "image": media_url(project["image"]),
    }
    for field in fields:
        fallback = project[field]
        translated = project[f"{field}_en"]
        result[field] = (translated or fallback) if public and wants_english() else fallback
        if not public:
            result[f"{field}_en"] = translated
    result["tagline_html"] = MARKDOWN.renderInline(result["tagline"])
    if details and public:
        result["body_html"] = MARKDOWN.render(result["body"])
    return result


def list_projects(*, public=False):
    projects = db().execute("SELECT id, title, title_en, tagline, tagline_en, image FROM projects ORDER BY id")
    return [project_payload(project, public=public) for project in projects]


def find_project(project_id):
    if project_id > 2**63 - 1:
        abort(404)
    project = db().execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if project is None:
        abort(404)
    return project


def uploaded_image():
    upload = request.files.get("image")
    if not upload or not upload.filename:
        return None
    stream = upload.stream
    if stream.seek(0, os.SEEK_END) > UPLOAD_LIMITS[request.endpoint] * MIB:
        abort(413)
    stream.seek(0)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(stream, formats=("JPEG", "PNG", "WEBP")) as source:
                image = ImageOps.exif_transpose(source)
                image.thumbnail((1800, 1800))
                converted = image.convert("RGBA" if image.has_transparency_data else "RGB")
                converted.info.clear()
                return converted
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        abort(400, tr("Разрешение изображения должно быть до 24 мегапикселей.",
                      "The image resolution must be 24 megapixels or smaller."))
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError):
        abort(400, tr("Не удалось открыть изображение. Выберите JPG, PNG или WebP.",
                      "The image could not be opened. Choose a JPG, PNG or WebP file."))


def remove_file(path: Path):
    try:
        path.unlink(missing_ok=True)
    except OSError:
        app.logger.warning("Could not remove stale media file: %s", path.name, exc_info=True)


@contextmanager
def media_transaction():
    """Keep the previous image until the SQLite transaction commits."""
    new_path = None
    old_path = None

    def replace(existing, image=None, *, remove=False):
        nonlocal new_path, old_path
        if image is None and not remove:
            return existing
        if existing:
            old_path = MEDIA_DIR / existing
        if image is None:
            return None
        filename = f"{secrets.token_hex(16)}.webp"
        path = MEDIA_DIR / filename
        with path.open("xb") as target:
            new_path = path
            image.save(target, "WEBP", quality=86)
        return filename

    connection = db()
    try:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            yield replace
    except BaseException:
        if new_path is not None:
            remove_file(new_path)
        raise
    else:
        if old_path is not None:
            remove_file(old_path)


@app.get("/api/health")
def health():
    get_owner()
    return {"status": "ok"}


@app.get("/api/session")
def read_session():
    return session_payload(current_owner() is not None, needs_setup=get_owner() is None)


@app.post("/api/setup")
def setup():
    owner_exists = tr("Аккаунт владельца уже создан.", "The owner account already exists.")
    if get_owner() is not None:
        abort(409, owner_exists)
    data = json_fields()
    email = text_field(data, "email", "Email", 254).lower()
    if not EMAIL_PATTERN.fullmatch(email):
        abort(400, tr("Введите корректный email.", "Enter a valid email address."))
    password = data.get("password")
    if not isinstance(password, str) or not 12 <= len(password) <= 256:
        abort(400, tr("Пароль должен содержать от 12 до 256 символов.",
                      "The password must be between 12 and 256 characters."))
    phrase = text_field(data, "phrase", tr("Секретная фраза", "Setup phrase"), 32)
    row = db().execute("SELECT nonce FROM setup WHERE id = 1").fetchone()
    if row is None:
        abort(409, owner_exists)
    if not secrets.compare_digest(setup_phrase(row["nonce"]).encode(), phrase.encode()):
        abort(403, tr("Неверная секретная фраза первого запуска.", "The setup phrase is incorrect."))

    password_hash = generate_password_hash(password)
    with db() as connection:
        created = connection.execute(
            "INSERT INTO owner (id, email, password_hash) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING",
            (email, password_hash),
        )
        if created.rowcount == 0:
            abort(409, owner_exists)
        connection.execute("DELETE FROM setup WHERE id = 1")
        session_id = create_session(connection)
    return signed_in(session_id), 201


@app.post("/api/login")
def login():
    data = json_fields()
    email = text_field(data, "email", "Email", 254).lower()
    password = data.get("password")
    if not isinstance(password, str) or not 1 <= len(password) <= 256:
        abort(400, tr("Укажите пароль.", "Enter your password."))
    owner = db().execute("SELECT * FROM owner WHERE email = ?", (email,)).fetchone()
    valid = check_password_hash(owner["password_hash"] if owner else DUMMY_PASSWORD_HASH, password)
    if not valid or owner is None:
        abort(401, tr("Неверный email или пароль.", "Incorrect email or password."))

    with db() as connection:
        session_id = create_session(connection)
    return signed_in(session_id)


@app.post("/api/logout")
def logout():
    with db() as connection:
        connection.execute("DELETE FROM sessions WHERE id = ?", (session.get("sid"),))
    session.clear()
    return "", 204


@app.get("/api/me")
def account():
    return {"profile": profile_payload(require_owner(), private=True), "projects": list_projects()}


@app.put("/api/me")
def save_profile():
    require_owner()
    name = text_field(request.form, "name", tr("Имя", "Name"), 80)
    bio = text_field(request.form, "bio", tr("О себе", "About"), 1600, required=False, markdown=True)
    image = uploaded_image()
    with media_transaction() as replace:
        current = get_owner()
        contacts = contact_settings(request.form, current["contacts"])
        avatar = replace(current["avatar"], image, remove=request.form.get("remove_image") == "1")
        db().execute(
            "UPDATE owner SET name = ?, bio = ?, avatar = ?, contacts = ? WHERE id = 1",
            (name, bio, avatar, contacts),
        )
        updated = get_owner()
    return profile_payload(updated, private=True)


def project_fields(*, updating=False):
    fields = (
        ("title", tr("Название", "Title"), 100, False),
        ("tagline", tr("Слоган", "Tagline"), 180, True),
        ("body", tr("Описание", "Description"), 12000, True),
    )
    form = request.form
    russian = [text_field(form, key, label, limit, markdown=md) for key, label, limit, md in fields]
    english = []
    for key, label, limit, md in fields:
        translated_key = f"{key}_en"
        value = None
        if not updating or translated_key in form:
            value = text_field(form, translated_key, f"{label} (EN)", limit, required=False, markdown=md)
        english.append(value)
    return (*russian, *english)


@app.post("/api/me/projects")
def create_project():
    owner = require_owner()
    if not owner["name"]:
        abort(409, tr("Сначала сохраните профиль.", "Save your profile first."))
    fields = project_fields()
    image = uploaded_image()
    with media_transaction() as replace:
        filename = replace(None, image)
        result = db().execute(
            "INSERT INTO projects (title, tagline, body, title_en, tagline_en, body_en, image) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (*fields, filename),
        )
        project = find_project(result.lastrowid)
    return project_payload(project, details=True), 201


@app.get("/api/me/projects/<int:project_id>")
def read_owned_project(project_id):
    require_owner()
    return project_payload(find_project(project_id), details=True)


@app.put("/api/me/projects/<int:project_id>")
def update_project(project_id):
    require_owner()
    fields = project_fields(updating=True)
    image = uploaded_image()
    with media_transaction() as replace:
        project = find_project(project_id)
        filename = replace(project["image"], image, remove=request.form.get("remove_image") == "1")
        db().execute(
            "UPDATE projects SET title = ?, tagline = ?, body = ?, "
            "title_en = COALESCE(?, title_en), tagline_en = COALESCE(?, tagline_en), "
            "body_en = COALESCE(?, body_en), image = ? WHERE id = ?",
            (*fields, filename, project_id),
        )
        updated = find_project(project_id)
    return project_payload(updated, details=True)


@app.delete("/api/me/projects/<int:project_id>")
def delete_project(project_id):
    require_owner()
    with media_transaction() as replace:
        project = find_project(project_id)
        replace(project["image"], remove=True)
        db().execute("DELETE FROM projects WHERE id = ?", (project_id,))
    return "", 204


@app.get("/api/portfolio")
def public_profile():
    owner = get_owner()
    if owner is None or not owner["name"]:
        return {"profile": None, "projects": [], "needs_setup": owner is None}
    profile = profile_payload(owner)
    profile["bio_html"] = MARKDOWN.render(profile["bio"])
    return {"profile": profile, "projects": list_projects(public=True), "needs_setup": False}


@app.get("/api/portfolio/<int:project_id>")
def public_project(project_id):
    owner = get_owner()
    if owner is None or not owner["name"]:
        abort(404)
    return {
        "profile": profile_payload(owner),
        "project": project_payload(find_project(project_id), details=True, public=True),
    }


@app.get("/media/<filename>")
def media(filename):
    if not re.fullmatch(r"[a-f0-9]{32}\.webp", filename):
        abort(404)
    return send_from_directory(MEDIA_DIR, filename, mimetype="image/webp")
