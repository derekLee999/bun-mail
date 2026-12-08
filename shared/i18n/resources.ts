// i18next resources for every language, assembled from one file per area.
//
// Each area file holds a single top-level object named after the area
// (`app.json` → `{ "app": { … } }`), so areas can be edited independently
// without two people touching the same file.

import zhAccounts from "./locales/zh-CN/accounts.json";
import zhApp from "./locales/zh-CN/app.json";
import zhCommon from "./locales/zh-CN/common.json";
import zhComposer from "./locales/zh-CN/composer.json";
import zhErrors from "./locales/zh-CN/errors.json";
import zhList from "./locales/zh-CN/list.json";
import zhMail from "./locales/zh-CN/mail.json";
import zhNotify from "./locales/zh-CN/notify.json";
import zhProviders from "./locales/zh-CN/providers.json";
import zhReader from "./locales/zh-CN/reader.json";
import zhServer from "./locales/zh-CN/server.json";
import zhSettings from "./locales/zh-CN/settings.json";
import zhShell from "./locales/zh-CN/shell.json";
import zhSidebar from "./locales/zh-CN/sidebar.json";
import zhTranslate from "./locales/zh-CN/translate.json";
import zhUpdate from "./locales/zh-CN/update.json";

import enAccounts from "./locales/en/accounts.json";
import enApp from "./locales/en/app.json";
import enCommon from "./locales/en/common.json";
import enComposer from "./locales/en/composer.json";
import enErrors from "./locales/en/errors.json";
import enList from "./locales/en/list.json";
import enMail from "./locales/en/mail.json";
import enNotify from "./locales/en/notify.json";
import enProviders from "./locales/en/providers.json";
import enReader from "./locales/en/reader.json";
import enServer from "./locales/en/server.json";
import enSettings from "./locales/en/settings.json";
import enShell from "./locales/en/shell.json";
import enSidebar from "./locales/en/sidebar.json";
import enTranslate from "./locales/en/translate.json";
import enUpdate from "./locales/en/update.json";

const zhCN = {
  ...zhCommon,
  ...zhApp,
  ...zhSidebar,
  ...zhList,
  ...zhReader,
  ...zhComposer,
  ...zhSettings,
  ...zhAccounts,
  ...zhUpdate,
  ...zhProviders,
  ...zhTranslate,
  ...zhNotify,
  ...zhMail,
  ...zhServer,
  ...zhShell,
  // shell.json keeps its codes under `errors` too; merge instead of replacing.
  errors: { ...zhErrors.errors, ...zhShell.errors },
};

const en = {
  ...enCommon,
  ...enApp,
  ...enSidebar,
  ...enList,
  ...enReader,
  ...enComposer,
  ...enSettings,
  ...enAccounts,
  ...enUpdate,
  ...enProviders,
  ...enTranslate,
  ...enNotify,
  ...enMail,
  ...enServer,
  ...enShell,
  // shell.json keeps its codes under `errors` too; merge instead of replacing.
  errors: { ...enErrors.errors, ...enShell.errors },
};

export const resources = {
  "zh-CN": { translation: zhCN },
  en: { translation: en },
};
