// Run before stylesheets and React to avoid flashing a light window on launch.
;(() => {
  const html = document.documentElement
  let theme
  try {
    theme = localStorage.getItem('sail.theme')
    if (localStorage.getItem('sail.language') === 'en') {
      html.lang = 'en'
      document.title = 'DBSail'
    }
  } catch {
    /* Storage may be disabled. */
  }
  const dark = theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  html.dataset.theme = dark ? 'dark' : 'light'
  html.style.colorScheme = dark ? 'dark' : 'light'
  html.style.backgroundColor = dark ? '#182130' : '#ffffff'
})()
