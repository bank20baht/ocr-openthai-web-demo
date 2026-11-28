import { ChangeDetectionStrategy, Component } from '@angular/core'
import type { ShellNavItem } from '@20baht/ui'
import { BahtAppShellDirective, BahtThemeToggleDirective } from '@20baht/angular'
import { ScanPage } from './modules/scan/scan.page'

/** The frame: brand, theme switch, the scan page. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BahtAppShellDirective, BahtThemeToggleDirective, ScanPage],
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly items: ShellNavItem[] = [{ key: 'scan', label: 'สแกนเอกสาร', href: '/' }]
}
