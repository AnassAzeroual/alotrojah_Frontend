import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  resource,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { CentersService } from '../../core/api/centers.service';
import { GroupsService } from '../../core/api/groups.service';
import { UsersService } from '../../core/api/users.service';
import { GroupDetailResponse, Weekday } from '../../core/api/models';
import { AuthService } from '../../core/auth/auth.service';
import { leaveController } from '../../core/guards/leave-controller';
import { EmptyStateComponent } from '../../shared/ui/empty-state/empty-state.component';
import {
  DropdownComponent,
  dropdownNumber,
  DropdownOption,
} from '../../shared/ui/dropdown/dropdown.component';
import { SpinnerComponent } from '../../shared/ui/spinner/spinner.component';

const WEEKDAY_KEYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

type GroupDetailWithCoTeacher = GroupDetailResponse['data']['group'] & {
  murajaa_teacher_id?: number | null;
  murajaa_teacher_name?: string | null;
};

/** Loaded-state snapshot for the edit-mode dirty comparison. */
interface GroupEditSeed {
  name: string;
  teacherId: number | null;
  murajaaTeacherId: number | null;
  capacity: number | null;
  days: string;
  active: boolean;
}

@Component({
  selector: 'app-group-form-page',
  standalone: true,
  imports: [
    FormsModule,
    RouterLink,
    TranslatePipe,
    DropdownComponent,
    SpinnerComponent,
    EmptyStateComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './group-form.page.html',
  styleUrl: './group-form.page.scss',
})
export class GroupFormPage {
  protected readonly num = dropdownNumber;
  protected readonly weekdayKeys = WEEKDAY_KEYS;

  private readonly groupsSvc = inject(GroupsService);
  private readonly centersSvc = inject(CentersService);
  private readonly usersSvc = inject(UsersService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  readonly saving = signal(false);

  protected readonly name = signal('');
  protected readonly centerId = signal<number | null>(null);
  protected readonly teacherId = signal<number | null>(null);
  protected readonly murajaaTeacherId = signal<number | null>(null);
  protected readonly capacity = signal<number | null>(null);
  protected readonly days = signal<Weekday[]>([]);
  protected readonly active = signal(true);

  /** Edit mode: router binds :id via withComponentInputBinding (`/groups/new` has none). */
  readonly id = input<number | null, string | null>(null, {
    transform: (v: string | null) => (v === null || v === '' ? null : Number(v)),
  });
  protected readonly editId = computed(() => {
    const v = this.id();
    return v !== null && Number.isInteger(v) && v > 0 ? v : null;
  });
  protected readonly isNew = computed(() => this.editId() === null);

  /** Only admins choose the center; supervisors are scoped server-side. */
  protected readonly isAdmin = computed(() => this.auth.role() === 'admin');

  /** Supervisor's own center — drives the same-center teacher picker. */
  protected readonly effectiveCenterId = computed(() =>
    this.isAdmin() ? this.centerId() : (this.auth.currentUser()?.center_id ?? null),
  );

  /** Dirty guard: any filled composer field blocks route leave. */
  protected readonly leave = leaveController();
  isDirty(): boolean {
    const seed = this.editSeed();
    if (this.editId() !== null) {
      // An unavailable detail must not produce a false dirty prompt.
      if (this.detailLoading() || this.detailFailed()) return false;
      // Edit mode compares against the loaded snapshot (centers/levels
      // row-edit pattern); an unloaded form counts as dirty.
      if (!seed) return true;
      const cur = this.snapshot();
      return (
        cur.name !== seed.name ||
        cur.teacherId !== seed.teacherId ||
        cur.murajaaTeacherId !== seed.murajaaTeacherId ||
        cur.capacity !== seed.capacity ||
        cur.days !== seed.days ||
        cur.active !== seed.active
      );
    }
    return (
      this.name().trim() !== '' ||
      this.centerId() !== null ||
      this.teacherId() !== null ||
      this.murajaaTeacherId() !== null ||
      this.capacity() !== null ||
      this.days().length > 0
    );
  }

  protected readonly canSave = computed(
    () =>
      this.name().trim() !== '' &&
      this.teacherId() !== null &&
      (!this.isAdmin() || this.centerId() !== null) &&
      !this.saving(),
  );

  private readonly centersRes = resource({
    params: () => ({ allow: this.isAdmin() }),
    loader: ({ params }) =>
      params.allow ? firstValueFrom(this.centersSvc.list()) : Promise.resolve(null),
  });

  protected readonly centerOptions = computed<DropdownOption[]>(() => {
    const data = this.centersRes.hasValue() ? (this.centersRes.value()?.data ?? []) : [];
    return [
      { value: '', labelKey: 'registrations.pick_center' },
      ...data.map((c) => ({ value: c.id, label: c.name })),
    ];
  });

  private readonly teachersRes = resource({
    params: () => ({ centerId: this.effectiveCenterId() }),
    loader: ({ params }) => {
      if (params.centerId === null) return Promise.resolve([]);
      return this.usersSvc.listAll({ role: 'teacher', center_id: params.centerId });
    },
  });

  /** Edit mode: load the group once, then seed the composer (never clobber user edits on refires). */
  private readonly editSeed = signal<GroupEditSeed | null>(null);
  private readonly seededFor = signal<number | null>(null);
  private readonly detailRes = resource({
    params: () => ({ id: this.editId() }),
    loader: ({ params }) =>
      params.id === null ? Promise.resolve(null) : firstValueFrom(this.groupsSvc.detail(params.id)),
  });
  protected readonly detailLoading = computed(
    () => this.editId() !== null && this.detailRes.isLoading(),
  );
  protected readonly detailFailed = computed(
    () => this.editId() !== null && this.detailRes.error() !== undefined,
  );

  constructor() {
    effect(() => {
      const id = this.editId();
      const g = this.detailRes.hasValue()
        ? (this.detailRes.value()?.group as GroupDetailWithCoTeacher | undefined)
        : undefined;
      if (id === null || !g || this.seededFor() === id) return;
      this.name.set(g.name);
      this.centerId.set(g.center_id);
      this.teacherId.set(g.teacher?.id ?? null);
      this.murajaaTeacherId.set(g.murajaa_teacher_id ?? null);
      this.capacity.set(g.capacity);
      this.days.set(
        g.schedule_days
          ? g.schedule_days
              .split(',')
              .map((d) => d.trim())
              .filter((d): d is Weekday => WEEKDAY_KEYS.some((k) => k === d))
          : [],
      );
      this.active.set(g.is_active);
      this.editSeed.set(this.snapshot());
      this.seededFor.set(id);
    });
  }

  private snapshot(): GroupEditSeed {
    return {
      name: this.name().trim(),
      teacherId: this.teacherId(),
      murajaaTeacherId: this.murajaaTeacherId(),
      capacity: this.capacity(),
      days: this.days().join(','),
      active: this.active(),
    };
  }

  protected readonly teacherOptions = computed<DropdownOption[]>(() =>
    (this.teachersRes.value() ?? []).map((u) => ({
      value: u.id,
      label: u.full_name,
    })),
  );

  protected readonly murajaaTeacherOptions = computed<DropdownOption[]>(() => {
    const all = this.teachersRes.value() ?? [];
    const options = all
      .filter((u) => u.teacher_type === 'murajaa' || u.teacher_type === 'both')
      .map((u) => ({
        value: u.id,
        label: u.full_name,
      }));
    const selected = this.murajaaTeacherId();
    if (selected !== null && !options.some((option) => option.value === selected)) {
      const legacy = all.find((u) => u.id === selected);
      if (legacy) options.push({ value: legacy.id, label: legacy.full_name });
    }
    return options;
  });

  protected onCenterChange(v: number | null): void {
    // Teachers are center-scoped, so switching centers invalidates the pick.
    this.teacherId.set(null);
    this.murajaaTeacherId.set(null);
    this.centerId.set(v);
  }

  protected toggleDay(day: Weekday): void {
    this.days.update((d) => (d.includes(day) ? d.filter((x) => x !== day) : [...d, day]));
  }

  protected onCapacityInput(v: string): void {
    if (v.trim() === '') {
      this.capacity.set(null);
      return;
    }
    const n = Number(v);
    this.capacity.set(Number.isNaN(n) ? null : n);
  }

  protected submit(): void {
    if (!this.canSave()) return;
    const id = this.editId();
    if (id === null) {
      this.submitCreate();
      return;
    }
    this.saving.set(true);
    this.groupsSvc
      .update(id, {
        name: this.name().trim(),
        teacher_id: this.teacherId()!,
        murajaa_teacher_id: this.murajaaTeacherId(),
        capacity: this.capacity(),
        schedule_days: this.days(),
        is_active: this.active(),
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          // Re-snapshot so the guard is clean for the ride back to detail.
          this.editSeed.set(this.snapshot());
          void this.router.navigate(['/groups', id]);
        },
        error: () => this.saving.set(false),
      });
  }

  private submitCreate(): void {
    if (!this.canSave()) return;
    const centerId = this.effectiveCenterId();
    const teacherId = this.teacherId();
    if (centerId === null || teacherId === null) return;
    this.saving.set(true);
    this.groupsSvc
      .create({
        name: this.name().trim(),
        center_id: centerId,
        teacher_id: teacherId,
        murajaa_teacher_id: this.murajaaTeacherId(),
        capacity: this.capacity(),
        schedule_days: this.days(),
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.name.set('');
          this.centerId.set(null);
          this.teacherId.set(null);
          this.murajaaTeacherId.set(null);
          this.capacity.set(null);
          this.days.set([]);
          void this.router.navigate(['/groups']);
        },
        error: () => this.saving.set(false),
      });
  }
}
