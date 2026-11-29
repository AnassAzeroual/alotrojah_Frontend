import { Routes } from '@angular/router';
import { roleGuard } from '../../core/auth/role.guard';
import { dirtyGuard } from '../../core/guards/dirty.guard';

export const ENTRY_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('../workspace/workspace.page').then((m) => m.WorkspacePage),
    canActivate: [roleGuard],
    canDeactivate: [dirtyGuard],
    data: { roles: ['admin', 'supervisor', 'teacher'] },
  },
];
