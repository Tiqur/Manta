export type ThemeId = 'manta' | 'dracula' | 'nord' | 'gruvbox'

export type Theme = {
  id: ThemeId
  label: string
  description: string
  themeColor: string
  preview: {
    main: string
    side: string
    raised: string
    text: string
    accent: string
    bubble: string
    link: string
  }
}

export const themes: Theme[] = [
  {
    id: 'manta',
    label: 'Manta',
    description: 'Default neutral grayscale with a steel-blue study accent.',
    themeColor: '#141414',
    preview: {
      main: '#141414',
      side: '#111111',
      raised: '#1c1c1c',
      text: '#e6e6e6',
      accent: '#b9d7f2',
      bubble: '#242b33',
      link: '#a8c8e8',
    },
  },
  {
    id: 'dracula',
    label: 'Dracula',
    description: 'Deep charcoal, pink highlight and plum messages.',
    themeColor: '#282a36',
    preview: {
      main: '#282a36',
      side: '#282a36',
      raised: '#343746',
      text: '#f8f8f2',
      accent: '#ff79c6',
      bubble: '#40344f',
      link: '#8be9fd',
    },
  },
  {
    id: 'nord',
    label: 'Nord',
    description: 'Polar-night slate with cool frost-blue accents.',
    themeColor: '#2e3440',
    preview: {
      main: '#2e3440',
      side: '#242933',
      raised: '#363c4a',
      text: '#eceff4',
      accent: '#88c0d0',
      bubble: '#434c5e',
      link: '#88c0d0',
    },
  },
  {
    id: 'gruvbox',
    label: 'Gruvbox',
    description: 'Warm dark browns with amber highlights.',
    themeColor: '#282828',
    preview: {
      main: '#282828',
      side: '#1d2021',
      raised: '#32302f',
      text: '#ebdbb2',
      accent: '#fabd2f',
      bubble: '#3c3836',
      link: '#83a598',
    },
  },
]

const storageKey = 'manta-theme'

function isThemeId(value: string | null): value is ThemeId {
  return themes.some((theme) => theme.id === value)
}

export function readTheme(): ThemeId {
  if (typeof localStorage === 'undefined') return 'manta'
  const stored = localStorage.getItem(storageKey)
  return isThemeId(stored) ? stored : 'manta'
}

export function applyTheme(id: ThemeId) {
  const theme = themes.find((item) => item.id === id) ?? themes[0]
  document.documentElement.dataset.theme = theme.id
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = theme.themeColor
  try {
    localStorage.setItem(storageKey, theme.id)
  } catch {
    // Private or full storage: the theme still applies for this page.
  }
}
