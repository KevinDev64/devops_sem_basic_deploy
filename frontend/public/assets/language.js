const preferenceKey = "portfolio-language";
const supported = ["ru", "en"];
const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
const automatic = preferred.map((tag) => tag?.toLowerCase().split("-")[0])
  .find((tag) => supported.includes(tag)) ?? "ru";

let stored;
try {
  stored = localStorage.getItem(preferenceKey);
} catch {
  // The browser may disable storage.
}

export let language = supported.includes(stored) ? stored : automatic;
export const t = (ru, en) => language === "en" ? en : ru;

export function initLanguage(onChange) {
  const switcher = document.querySelector("#language-switch");
  const buttons = [...switcher.querySelectorAll("button")];
  const updateLabels = () => {
    document.documentElement.lang = language;
    switcher.setAttribute("aria-label", t("Язык сайта", "Site language"));
    document.querySelector(".navigation").setAttribute("aria-label", t("Основная навигация", "Main navigation"));
    buttons.forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.language === language));
    });
    document.querySelector("#skip-link").textContent = t("Перейти к содержимому", "Skip to content");
    document.querySelectorAll(".wordmark-label").forEach((label) => {
      label.textContent = t("Портфолио", "Portfolio");
    });
    document.querySelector("#projects-link").textContent = t("Проекты", "Projects");
    document.querySelector("#admin-link").textContent = t("Личный кабинет", "Dashboard");
  };
  updateLabels();
  for (const button of buttons) {
    button.addEventListener("click", () => {
      if (button.dataset.language === language) return;
      language = button.dataset.language;
      let saved = false;
      try {
        localStorage.setItem(preferenceKey, language);
        saved = true;
      } catch {
        // The current page can still use the chosen language.
      }
      updateLabels();
      onChange(saved);
    });
  }
}
