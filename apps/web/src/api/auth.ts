import {
  type AuthStatusResponse,
  authStatusResponseSchema,
  authUserResponseSchema,
  type LoginRequest,
  type RegisterRequest,
} from '@acc/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client.js';

export const authStatusKey = ['auth', 'status'] as const;

export function useAuthStatus() {
  return useQuery({
    queryKey: authStatusKey,
    queryFn: () => apiRequest('/api/v1/auth/status', { schema: authStatusResponseSchema }),
    staleTime: 60_000,
    retry: 1,
  });
}

/** After login/register/logout, the auth status is the single source of truth. */
function useSetAuthenticated() {
  const queryClient = useQueryClient();
  return (user: AuthStatusResponse['user']) => {
    queryClient.setQueryData<AuthStatusResponse>(authStatusKey, {
      setupRequired: false,
      user,
    });
  };
}

export function useLogin() {
  const setAuth = useSetAuthenticated();
  return useMutation({
    mutationFn: (body: LoginRequest) =>
      apiRequest('/api/v1/auth/login', { method: 'POST', body, schema: authUserResponseSchema }),
    onSuccess: ({ user }) => setAuth(user),
  });
}

export function useRegister() {
  const setAuth = useSetAuthenticated();
  return useMutation({
    mutationFn: (body: RegisterRequest) =>
      apiRequest('/api/v1/auth/register', { method: 'POST', body, schema: authUserResponseSchema }),
    onSuccess: ({ user }) => setAuth(user),
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest('/api/v1/auth/logout', { method: 'POST' }),
    onSettled: () => {
      // Update the (observed) auth query in place, then drop every other cached query so no
      // data from the session survives sign-out. `queryClient.clear()` would also remove the
      // auth query that mounted components observe, leaving the UI on the signed-in screen.
      queryClient.setQueryData<AuthStatusResponse>(authStatusKey, {
        setupRequired: false,
        user: null,
      });
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== authStatusKey[0] });
    },
  });
}
