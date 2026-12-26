import { Monitor, Moon, Sun } from 'lucide-react';
import { setThemePreference, themePreferences, useThemePreference, type ThemePreference } from '@/lib/theme';

export const themeOptions: Record<ThemePreference, { label: string; hint: string; icon: typeof Sun }> = {
  system: { label: 'Sistema', hint: 'Acompanha o aparelho', icon: Monitor },
  light: { label: 'Claro', hint: 'Sempre claro', icon: Sun },
  dark: { label: 'Escuro', hint: 'Sempre escuro', icon: Moon },
};

/** Miniatura de tela: as classes `paper` e `dark` dão as cores de cada tema, seja qual for o tema em uso. */
const Sample = ({ theme }: { theme: 'paper' | 'dark' }) => (
  <span className={`${theme} theme-sample`}><span><i /><i /><b /></span></span>
);

export function AppearancePanel() {
  const preference = useThemePreference();
  return (
    <section className="panel grid gap-4" aria-labelledby="appearance-title">
      <div className="panel-header">
        <div><div className="section-kicker">APARÊNCIA</div><h2 id="appearance-title">Tema da tela</h2></div>
      </div>
      <p className="section-note m-0">Vale só neste aparelho. Contratos, recibos e impressões continuam claros.</p>
      <fieldset className="theme-options">
        <legend className="sr-only">Tema da tela</legend>
        {themePreferences.map((value) => {
          const { label, hint, icon: Icon } = themeOptions[value];
          return (
            <label key={value} className="theme-option">
              <input type="radio" name="theme" value={value} checked={preference === value} onChange={() => setThemePreference(value)} aria-describedby={`theme-${value}`} />
              <span className="theme-samples" aria-hidden="true">
                {value !== 'dark' && <Sample theme="paper" />}
                {value !== 'light' && <Sample theme="dark" />}
              </span>
              <span className="theme-option-text"><strong><Icon size={16} aria-hidden="true" /> {label}</strong><small id={`theme-${value}`}>{hint}</small></span>
            </label>
          );
        })}
      </fieldset>
    </section>
  );
}
