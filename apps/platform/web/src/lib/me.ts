import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** The signed-in person. `role` is 'admin' or 'member'; the server enforces
 *  every rule, this only decides what the dashboard shows. */
export interface Me {
  id: string;
  email: string;
  role: string;
}

export const isAdminMe = (me: Me | undefined): boolean => me?.role === 'admin';

export function useMe(enabled = true) {
  return useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<Me>('/api/me'),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

/** Pages a member can open; anything else sends them to their inbox. */
export const MEMBER_PATHS = ['/mail', '/inbox', '/contacts', '/settings', '/keys', '/mcp'];
