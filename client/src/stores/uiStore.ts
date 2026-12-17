import { create } from 'zustand';

type ThemeMode = 'light' | 'dark';

interface UiState {
  theme: ThemeMode;
  toggleTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
}

function applyThemeClass(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

export const useUiStore = create<UiState>((set, get) => ({
  theme: 'light',
  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'light' ? 'dark' : 'light';
    applyThemeClass(next);
    set({ theme: next });
  },
  setTheme: (theme) => {
    applyThemeClass(theme);
    set({ theme });
  },
}));
