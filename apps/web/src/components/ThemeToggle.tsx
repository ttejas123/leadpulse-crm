import { Icon, type IconName } from './Icon';
import { useTheme, type ThemePref } from '../lib/theme';

const OPTIONS: { value: ThemePref; label: string; icon: IconName }[] = [
  { value: 'light', label: 'Light theme', icon: 'sun' },
  { value: 'dark', label: 'Dark theme', icon: 'moon' },
  { value: 'system', label: 'Match system theme', icon: 'monitor' },
];

/** Segmented Light / Dark / System switch. */
export function ThemeToggle() {
  const { pref, setPref } = useTheme();
  return (
    <div className="theme-switch" role="group" aria-label="Colour theme">
      {OPTIONS.map((o) => (
        <button key={o.value} type="button" aria-label={o.label} title={o.label} aria-pressed={pref === o.value} onClick={() => setPref(o.value)}>
          <Icon name={o.icon} size={15} />
        </button>
      ))}
    </div>
  );
}
