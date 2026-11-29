import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { AuthService } from '../../core/auth/auth.service';
import { internalReturnUrl } from '../../core/auth/role.guard';
import { SpinnerComponent } from '../../shared/ui/spinner/spinner.component';
import { PasswordFieldComponent } from '../../shared/ui/password-field/password-field.component';
import { AppDialogService } from '../../shared/ui/app-dialog/app-dialog.service';
import { AuthTopbarComponent } from './auth-topbar.component';
import { APP_VERSION_SHORT } from '../../core/version';

interface LoginForm {
  email: FormControl<string>;
  password: FormControl<string>;
}

@Component({
  selector: 'app-login-page',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    TranslatePipe,
    SpinnerComponent,
    AuthTopbarComponent,
    PasswordFieldComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './login.page.html',
  styleUrl: './login.page.scss',
})
export class LoginPage {
  private readonly auth = inject(AuthService);
  private readonly dialogs = inject(AppDialogService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly loading = signal(false);
  readonly version = APP_VERSION_SHORT;

  readonly form = new FormGroup<LoginForm>({
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    password: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(8)],
    }),
  });

  recovery(): void {
    this.dialogs.alert('auth.recovery', 'auth.recovery_hint').subscribe();
  }

  submit(): void {
    if (this.form.invalid || this.loading()) return;
    this.loading.set(true);
    const { email, password } = this.form.getRawValue();
    this.auth.login(email, password).subscribe({
      next: () => {
        this.loading.set(false);
        const returnUrl = internalReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));
        void this.router.navigateByUrl(returnUrl ?? '/', { replaceUrl: true });
      },
      // API failures surface in the global error dialog (errorInterceptor).
      error: () => this.loading.set(false),
    });
  }
}
