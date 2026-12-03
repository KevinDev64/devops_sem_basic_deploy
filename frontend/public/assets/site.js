import { bindImageCrop } from "./image-crop.js";
import { initLanguage, language, t } from "./language.js";

const main = document.querySelector("#main");
const adminLink = document.querySelector("#admin-link");
const avatarPlaceholder = "/assets/avatar-placeholder.webp";
const avatarCrop = { limit: 15, width: 960, height: 960 };
const projectCrop = { limit: 25, width: 1792, height: 1008 };
const contactFields = [
  { key: "github", label: "GitHub", example: "https://github.com/username" },
  { key: "telegram", label: "Telegram", example: "https://t.me/username" },
  { key: "email", label: "Email", example: "hello@example.com" },
];
let csrf;

const escape = (value = "") => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);

const projectPath = (id) => `/${id}`;
const media = (path, fallback = "") => /^\/media\/[a-f0-9]{32}\.webp$/.test(path) ? path : fallback;

class RequestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = "GET", data } = {}) {
  const headers = { Accept: "application/json", "Accept-Language": language };
  let body = data;
  if (data && !(data instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(data);
  }
  if (method !== "GET") headers["X-CSRF-Token"] = csrf;
  const response = await fetch(`/api${path}`, { method, headers, body });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    const message = response.status === 429
      ? t("Слишком много попыток. Попробуйте чуть позже.", "Too many attempts. Try again shortly.")
      : payload?.error ?? (response.status === 413
        ? t("Файл превышает лимит загрузки.", "The file exceeds the upload limit.")
        : t("Сервис недоступен. Попробуйте позже.", "The service is unavailable. Try again later."));
    throw new RequestError(message, response.status);
  }
  if (payload.csrf) csrf = payload.csrf;
  return payload;
}

function show(title, html) {
  const brand = t("Портфолио", "Portfolio");
  document.title = title ? `${title} · ${brand}` : brand;
  main.innerHTML = html;
}

function renderError(error) {
  const notFound = error.status === 404;
  const title = notFound ? t("Страница не найдена", "Page not found") : t("Не удалось открыть страницу", "Could not open the page");
  show(title, `
    <section class="message-page">
      <h1>${title}</h1>
      <p>${notFound ? t("Проверьте адрес портфолио или проекта.", "Check the portfolio or project address.") : t("Попробуйте обновить страницу.", "Try refreshing the page.")}</p>
      <a class="button button-primary" href="/">${t("На главную", "Home")}</a>
    </section>`);
}

function projectArt(index, extraClass = "") {
  return `<div class="project-art art-${(index % 3) + 1} ${extraClass}" aria-hidden="true">
    <span></span><span></span><span></span>
  </div>`;
}

function contactButtons(contacts = {}) {
  return contactFields.map(({ key, label }) => {
    const value = contacts[key];
    if (!value) return "";
    const isEmail = key === "email";
    const url = isEmail ? `mailto:${encodeURIComponent(value).replace("%40", "@")}` : value;
    return `<a class="button button-outline" href="${escape(url)}" ${isEmail ? "" : 'target="_blank" rel="noopener noreferrer"'}>${label}</a>`;
  }).join("");
}

function portfolio(profile, projects) {
  if (!profile) {
    show("", `<section class="message-page"><h1>${t("Портфолио ещё не опубликовано", "This portfolio has not been published yet")}</h1></section>`);
    return;
  }
  show(profile.name, `
    <section class="hero" aria-label="${escape(profile.name)}">
      <div class="hero-copy">
        ${profile.bio ? `<div class="bio markdown">${profile.bio_html}</div>` : ""}
        <div class="button-group hero-actions">
          <a class="button button-primary" href="#projects">${t("Смотреть проекты", "View projects")}</a>
          ${contactButtons(profile.contacts)}
        </div>
      </div>
      <figure class="portrait">
        <img src="${media(profile.avatar, avatarPlaceholder)}" alt="${profile.avatar ? t(`Фото — ${escape(profile.name)}`, `Photo of ${escape(profile.name)}`) : t("Изображение профиля по умолчанию", "Default profile image")}" width="800" height="800">
      </figure>
    </section>
    <section id="projects" class="projects-section" aria-labelledby="projects-title">
      <div class="section-heading">
        <h2 id="projects-title">${t("Проекты", "Projects")}</h2>
        <span class="project-count">${projects.length}</span>
      </div>
      ${projects.length ? `<div class="project-grid">${projects.map((project, index) => {
        const cover = media(project.image);
        return `<article class="project-card">
          ${cover ? `<img class="project-thumbnail" src="${cover}" alt="" loading="lazy">` : projectArt(index)}
          <div class="card-copy">
            <h3><a class="project-card-link" href="${projectPath(project.id)}">${escape(project.title)}</a></h3>
            <p class="markdown">${project.tagline_html}</p>
          </div>
        </article>`;
      }).join("")}</div>` : `<p class="empty">${t("Здесь пока нет проектов.", "No projects yet.")}</p>`}
    </section>`);
}

function projectPage(profile, project) {
  const cover = media(project.image);
  show(project.title, `
    <article class="project-detail">
      <a class="back-link" href="/#projects">${t("Все проекты", "All projects")} · ${escape(profile.name)}</a>
      ${cover ? `<img class="project-cover" src="${cover}" alt="">` : projectArt(project.id - 1, "project-cover")}
      <div class="article-copy">
        <h1>${escape(project.title)}</h1>
        <div class="project-body markdown">${project.body_html}</div>
      </div>
    </article>`);
}

function feedback(message, error = false) {
  const output = document.querySelector("#form-feedback");
  if (!output) return;
  output.textContent = message;
  output.classList.toggle("error", error);
}

const offline = () => t("Не удалось связаться с сервером.", "Could not reach the server.");

function handleForm(id, submit, cropOptions) {
  const form = document.getElementById(id);
  const controls = [...form.querySelectorAll('button[type="submit"], #delete-project')];
  const applyCrop = cropOptions ? bindImageCrop(form, cropOptions) : null;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    applyCrop?.(data);
    controls.forEach((button) => { button.disabled = true; });
    feedback("");
    try {
      await submit(data);
    } catch (error) {
      if (error.status === 401 && id !== "login-form") {
        await adminPage([]);
      } else {
        feedback(error instanceof RequestError ? error.message : offline(), true);
      }
    } finally {
      controls.forEach((button) => { button.disabled = false; });
    }
  });
}

const formFeedback = '<p id="form-feedback" class="form-feedback" role="status"></p>';

function setupPage() {
  const heading = t("Первый запуск", "First-time setup");
  show(heading, `
    <section class="auth-layout">
      <div class="auth-intro">
        <h1>${heading}</h1>
        <p>${t("Создайте аккаунт владельца, чтобы настроить своё портфолио.", "Create the owner account to set up your portfolio.")}</p>
      </div>
      <form class="panel form" id="setup-form" method="post">
        <h2>${t("Аккаунт владельца", "Owner account")}</h2>
        <label>Email<input name="email" type="email" autocomplete="username" maxlength="254" required></label>
        <label>${t("Пароль", "Password")}<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="256" aria-describedby="password-hint" required></label>
        <p class="hint" id="password-hint">${t("Минимум 12 символов.", "At least 12 characters.")}</p>
        <label>${t("Секретная фраза", "Setup phrase")}<input name="phrase" type="password" autocomplete="off" maxlength="32" aria-describedby="phrase-hint" required></label>
        <p class="hint" id="phrase-hint">${t("Скопируйте фразу первого запуска из вывода", "Copy the setup phrase from the output of")} <code>docker compose logs backend</code>.</p>
        ${formFeedback}
        <button type="submit" class="button button-primary">${t("Создать аккаунт", "Create account")}</button>
      </form>
    </section>`);
  handleForm("setup-form", async (data) => {
    await api("/setup", { method: "POST", data: Object.fromEntries(data) });
    window.location.replace("/admin");
  });
}

function loginPage() {
  const heading = t("Вход", "Sign in");
  show(heading, `
    <section class="auth-layout">
      <div class="auth-intro">
        <h1>${t("Личный кабинет", "Dashboard")}</h1>
        <p>${t("Войдите, чтобы настроить своё портфолио и опубликовать проекты.", "Sign in to edit your portfolio and publish projects.")}</p>
      </div>
      <form class="panel form" id="login-form" method="post">
        <h2>${heading}</h2>
        <label>Email<input name="email" type="email" autocomplete="username" maxlength="254" required></label>
        <label>${t("Пароль", "Password")}<input name="password" type="password" autocomplete="current-password" maxlength="256" required></label>
        ${formFeedback}
        <button type="submit" class="button button-primary">${heading}</button>
      </form>
    </section>`);
  handleForm("login-form", async (data) => {
    await api("/login", { method: "POST", data: Object.fromEntries(data) });
    window.location.assign("/admin");
  });
}

function imageField(label, url, { limit }, fallback = "") {
  const source = media(url, fallback);
  return `<div class="image-field">
    <img class="image-preview" ${source ? `src="${source}"` : "hidden"} alt="">
    <div>
      <button type="button" class="button button-outline" data-pick-photo aria-describedby="image-hint">${label}</button>
      <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden>
      <p class="hint" id="image-hint">${t(`JPG, PNG или WebP до ${limit} МБ.`, `JPG, PNG or WebP up to ${limit} MB.`)}</p>
      <p class="hint" data-photo-status role="status"></p>
      ${url ? `<label class="checkbox"><input type="checkbox" name="remove_image" value="1"> ${t("Удалить текущее фото", "Remove current photo")}</label>` : ""}
    </div>
  </div>`;
}

function contactSettings(contacts = {}) {
  return `<fieldset class="contact-settings">
    <legend>${t("Контакты", "Contacts")}</legend>
    ${contactFields.map(({ key, label, example }) => {
      const { value = "", visible = false } = contacts[key] ?? {};
      const isEmail = key === "email";
      return `<div class="contact-setting">
        <label for="contact-${key}">${label}</label>
        <input class="contact-switch" type="checkbox" role="switch" name="show_${key}" value="1"
          data-contact-toggle="${key}" aria-label="${t(`Показывать ${label}`, `Show ${label}`)}" ${visible ? "checked" : ""}>
        <input id="contact-${key}" type="${isEmail ? "email" : "url"}" name="contact_${key}" maxlength="${isEmail ? 254 : 512}"
          value="${escape(value)}" placeholder="${example}" autocomplete="off" ${visible ? "required" : ""}>
      </div>`;
    }).join("")}
    <p class="hint">${t("Включённые контакты появятся на главной после сохранения.", "Enabled contacts appear on the home page after saving.")}</p>
  </fieldset>`;
}

function dashboard({ profile, projects }, saved = false) {
  const published = Boolean(profile.name);
  const heading = t("Личный кабинет", "Dashboard");
  show(heading, `
    <section class="admin-page">
      <div class="admin-heading">
        <h1>${heading}</h1>
        <button type="button" class="button button-outline" id="logout">${t("Выйти", "Sign out")}</button>
      </div>
      <div class="dashboard">
        <form class="panel form" id="profile-form">
          <h2>${t("Профиль", "Profile")}</h2>
          <label>${t("Имя", "Name")}<input name="name" autocomplete="name" maxlength="80" required value="${escape(profile.name)}"></label>
          <label>${t("О себе", "About me")}<textarea name="bio" rows="5" maxlength="1600" aria-describedby="bio-hint">${escape(profile.bio)}</textarea></label>
          <p class="hint" id="bio-hint">${t("Начните строку с # и пробела, чтобы добавить заголовок.", "Start a line with # and a space to add a heading.")}</p>
          ${imageField(t("Выбрать аватар", "Choose avatar"), profile.avatar, avatarCrop, avatarPlaceholder)}
          ${contactSettings(profile.contacts)}
          ${formFeedback}
          <button type="submit" class="button button-primary">${t("Сохранить профиль", "Save profile")}</button>
        </form>
        <section class="panel admin-projects" aria-labelledby="admin-projects-title">
          <div class="panel-heading">
            <h2 id="admin-projects-title">${t("Проекты", "Projects")}</h2>
            ${published ? `<a href="/admin/projects/new" class="button button-primary">${t("Новый проект", "New project")}</a>` : ""}
          </div>
          ${projects.length ? `<ul class="admin-project-list">${projects.map((project) => `
            <li><div><h3>${escape(project.title)}</h3><p class="markdown">${project.tagline_html}</p></div>
              <a class="edit-link" href="/admin/projects/${project.id}" aria-label="${t(`Редактировать «${escape(project.title)}»`, `Edit “${escape(project.title)}”`)}">${t("Редактировать", "Edit")}</a>
            </li>`).join("")}</ul>` : `<p class="hint">${published
              ? t("Создайте первый проект, чтобы он появился в портфолио.", "Create your first project to show it in your portfolio.")
              : t("Сохраните профиль, чтобы добавить проект.", "Save your profile to add a project.")}</p>`}
        </section>
      </div>
    </section>`);
  if (saved) feedback(t("Профиль сохранён.", "Profile saved."));
  const form = document.querySelector("#profile-form");
  const { name, bio } = form.elements;
  form.querySelectorAll("[data-contact-toggle]").forEach((toggle) => {
    toggle.addEventListener("change", () => {
      form.elements.namedItem(`contact_${toggle.dataset.contactToggle}`).required = toggle.checked;
    });
  });
  let customBio = published || Boolean(profile.bio);
  const greeting = () => {
    const displayName = name.value.trim().replace(/[\\`*_~#[\]<>&]/g, "\\$&");
    return displayName ? `# ${t("Привет, я", "Hi, I’m")} ${displayName}` : "";
  };
  name.addEventListener("input", () => {
    if (!customBio) bio.value = greeting();
  });
  bio.addEventListener("input", () => { customBio = true; });
  document.querySelector("#logout").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api("/logout", { method: "POST" });
      window.location.assign("/admin");
    } catch (error) {
      feedback(error instanceof RequestError ? error.message : offline(), true);
      button.disabled = false;
    }
  });
  handleForm("profile-form", async (data) => {
    if (!customBio) data.set("bio", greeting());
    const updated = await api("/me", { method: "PUT", data });
    dashboard({ profile: updated, projects }, true);
    document.querySelector("#form-feedback").scrollIntoView({ block: "nearest" });
  }, avatarCrop);
}

function projectFields(project, english = false) {
  const suffix = english ? "_en" : "";
  const required = english ? "" : "required";
  const fields = [
    { key: "title", label: t("Название", "Title"), limit: 100 },
    { key: "tagline", label: t("Слоган", "Tagline"), limit: 180 },
    { key: "body", label: t("Описание", "Description"), limit: 12000 },
  ];
  return `<fieldset class="project-language">
    <legend>${english ? t("Английская версия · по желанию", "English version (optional)") : t("Русская версия · обязательна", "Russian version (required)")}</legend>
    ${fields.map(({ key, label, limit }) => {
      const name = key + suffix;
      const attributes = `id="${name}" name="${name}" maxlength="${limit}" ${required}`;
      const value = escape(project[name]);
      return `<div class="project-field">
        <div class="project-field-header">
          <label for="${name}">${label}</label>
          ${english ? `<button type="button" class="translate-button" data-translate="${key}" aria-label="${t(`Перевести поле «${label}» через Google Translate`, `Translate ${label} in Google Translate`)}">
            <img src="/assets/google-translate.png" width="18" height="18" alt=""> <span>${t("Перевести", "Translate")}</span>
          </button>` : ""}
        </div>
        ${key === "body" ? `<textarea ${attributes} rows="9">${value}</textarea>` : `<input ${attributes} value="${value}">`}
      </div>`;
    }).join("")}
  </fieldset>`;
}

function openTranslation(input) {
  const selected = input.value.slice(input.selectionStart, input.selectionEnd);
  const text = (selected || input.value).trim();
  if (!text) {
    feedback(t("Сначала заполните русское поле.", "Fill in the Russian field first."), true);
    input.focus();
    return;
  }
  if (text.length > 5000) {
    feedback(t("Выделите фрагмент до 5000 символов в русском поле и нажмите «Перевести» ещё раз.",
      "Select up to 5,000 characters in the Russian field, then click Translate again."), true);
    input.focus();
    return;
  }
  feedback("");
  const url = new URL("https://translate.google.com/");
  url.search = new URLSearchParams({ sl: "ru", tl: "en", text, op: "translate" });
  window.open(url.href, "_blank", "noopener,noreferrer");
}

function projectEditor(project = {}) {
  const url = project.id ? `/me/projects/${project.id}` : "/me/projects";
  const title = project.id ? t("Редактировать проект", "Edit project") : t("Новый проект", "New project");
  show(title, `
    <section class="editor-page">
      <a class="back-link" href="/admin">${t("Личный кабинет", "Dashboard")}</a>
      <h1>${title}</h1>
      <form class="panel form" id="project-form">
        <div class="project-languages">
          ${projectFields(project)}
          ${projectFields(project, true)}
        </div>
        <p class="hint">${t("Слоган и описание поддерживают Markdown. Пустые английские поля показываются на русском.",
          "The tagline and description support Markdown. Empty English fields fall back to Russian.")}</p>
        ${imageField(t("Выбрать фото проекта", "Choose project photo"), project.image, projectCrop)}
        ${formFeedback}
        <div class="button-group">
          <button type="submit" class="button button-primary">${t("Сохранить проект", "Save project")}</button>
          ${project.id ? `<a class="button button-outline" href="${projectPath(project.id)}">${t("Открыть проект", "Open project")}</a>` : ""}
          ${project.id ? `<button id="delete-project" class="button button-danger" type="button">${t("Удалить проект", "Delete project")}</button>` : ""}
        </div>
      </form>
    </section>`);
  handleForm("project-form", async (data) => {
    await api(url, { method: project.id ? "PUT" : "POST", data });
    window.location.assign("/admin");
  }, projectCrop);
  document.querySelectorAll("[data-translate]").forEach((button) => {
    button.addEventListener("click", () => openTranslation(document.getElementById(button.dataset.translate)));
  });
  document.querySelector("#delete-project")?.addEventListener("click", async () => {
    if (!window.confirm(t(`Удалить проект «${project.title}»?`, `Delete “${project.title}”?`))) return;
    const controls = [...document.querySelectorAll("#project-form button")];
    controls.forEach((button) => { button.disabled = true; });
    try {
      await api(url, { method: "DELETE" });
      window.location.assign("/admin");
    } catch (error) {
      feedback(error instanceof RequestError ? error.message : offline(), true);
      controls.forEach((button) => { button.disabled = false; });
    }
  });
}

async function adminPage(path) {
  const session = await api("/session");
  if (session.needs_setup) {
    window.location.replace("/setup");
    return;
  }
  adminLink.setAttribute("aria-current", "page");
  if (!session.authenticated) {
    loginPage();
    return;
  }
  const account = await api("/me");
  if (path.length === 0) {
    dashboard(account);
    return;
  }
  if (path.length !== 2 || path[0] !== "projects") throw new RequestError("", 404);
  if (!account.profile.name) {
    window.location.replace("/admin");
    return;
  }
  const id = path[1];
  if (id === "new") {
    projectEditor();
  } else if (/^[1-9]\d*$/.test(id)) {
    projectEditor(await api(`/me/projects/${id}`));
  } else {
    throw new RequestError("", 404);
  }
}

async function route() {
  const [page, ...path] = window.location.pathname.split("/").filter(Boolean);
  if (page === "admin") {
    await adminPage(path);
  } else if (page === "setup" && path.length === 0) {
    const session = await api("/session");
    if (session.needs_setup) {
      setupPage();
    } else {
      window.location.replace("/admin");
    }
  } else if (!page) {
    const { profile, projects, needs_setup } = await api("/portfolio");
    if (needs_setup) {
      window.location.replace("/setup");
      return;
    }
    portfolio(profile, projects);
  } else if (path.length === 0 && /^[1-9]\d*$/.test(page)) {
    const { profile, project } = await api(`/portfolio/${page}`);
    projectPage(profile, project);
  } else {
    throw new RequestError("", 404);
  }
  if (window.location.hash === "#projects") document.querySelector("#projects")?.scrollIntoView();
}

initLanguage((saved) => {
  if (saved) {
    window.location.reload();
  } else {
    route().catch(renderError);
  }
});
const loading = main.querySelector("[role=status]");
loading.textContent = t("Загрузка…", "Loading…");
route().catch(renderError);
