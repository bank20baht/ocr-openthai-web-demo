import { bootstrapApplication } from '@angular/platform-browser'
import { setLocale } from '@20baht/ui/engine'
import '@20baht/ui/components/alert'
import '@20baht/ui/components/app-shell'
import '@20baht/ui/components/badge'
import '@20baht/ui/components/button'
import '@20baht/ui/components/card'
import '@20baht/ui/components/empty-state'
import '@20baht/ui/components/form'
import '@20baht/ui/components/page-header'
import '@20baht/ui/components/pagination'
import '@20baht/ui/components/progress'
import '@20baht/ui/components/spinner'
import '@20baht/ui/components/tabs'
import '@20baht/ui/components/theme-toggle'
import '@20baht/ui/components/toast'
import { App } from './app/app'
import { appConfig } from './app/app.config'

// Built-in strings (validation, file picker) in Thai, before any <baht-*> renders.
setLocale('th')

bootstrapApplication(App, appConfig).catch((err: unknown) => {
  console.error(err)
})
