import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export const instructions = `## Экономия контекста
- Сначала найди файлы и строки. Читай нужные фрагменты, расширяй по необходимости. Не перечитывай неизменённое. Соблюдай обязательные инструкции.
- Фильтруй вывод до передачи модели. Длинные логи и результаты тестов сохраняй локально, возвращай код завершения, итог и уникальные ошибки с контекстом. Начни с 40–80 строк. Если вывод обрезан, дочитай нужную часть.
- Держи краткую карту файлов и решений в рамках задачи. Не дублируй документы. Объединяй независимые чтения. Не трать вызовы модели на опрос расхода.
- Только при разрешённом делегировании передавай цель, границы, ссылки на файлы, проверки и краткий итог без полной истории. Соблюдай выбор пользователя и доступность моделей. Для рутины предпочитай Luna, для реализации и ревью Sol, для сложной архитектуры Astra.
- Начинай ревью с diff и затронутых зависимостей. Не сокращай проверки, покрытие, OpenSpec и обязательные ревью. Сохраняй действующие правила доступа и деплоя.`;

export function globalRules() {
  const root = process.env.BB_DATA_DIR || join(homedir(), ".bb");
  try {
    const text = readFileSync(join(root, "AGENTS.md"), "utf8");
    return /<!-- bb-token-budget-v1 -->[\s\S]*?<!-- \/bb-token-budget-v1 -->/.test(text)
      ? "external" : "available";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "available" : "unreadable";
  }
}

export function registerEconomy(bb: BbPluginApi) {
  const db = bb.storage.database();
  db.exec("CREATE TABLE IF NOT EXISTS economy_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL)");
  const read = db.prepare("SELECT enabled FROM economy_settings WHERE id=1");
  const save = db.prepare("INSERT OR REPLACE INTO economy_settings(id,enabled) VALUES(1,?)");
  const status = () => {
    const source = globalRules();
    const enabled = (read.get() as {enabled:number} | undefined)?.enabled !== 0;
    return { enabled, source, active: enabled && source === "available" };
  };
  bb.agents.contributeInstructions(() => status().active ? instructions : null);
  return {
    status,
    set(enabled: boolean) {
      save.run(enabled ? 1 : 0);
      return status();
    }
  };
}
