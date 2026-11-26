import { useEffect, useState } from "react";

export type ThemeChoice = "system" | "light" | "dark";

const STORAGE_KEY = "urs:theme";

function loadTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "light" || v === "dark" || v === "system" ? v : "system";
  } catch {
    return "system";
  }
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const options: { value: ThemeChoice; label: string; title: string }[] = [
    { value: "light", label: "Terang", title: "Tema terang" },
    { value: "system", label: "Otomatis", title: "Ikuti sistem" },
    { value: "dark", label: "Gelap", title: "Tema gelap" },
  ];

  return (
    <div className="theme-toggle" role="group" aria-label="Tema tampilan">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={theme === opt.value ? "theme-btn active" : "theme-btn"}
          aria-pressed={theme === opt.value}
          title={opt.title}
          onClick={() => setTheme(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
