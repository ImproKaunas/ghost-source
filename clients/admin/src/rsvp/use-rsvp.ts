import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiUrl } from '@tryghost/admin-x-framework/helpers';
import { useFetchApi } from '@tryghost/admin-x-framework/hooks';

/**
 * Hooks for the staff RSVP endpoints (local fork feature): the registration
 * roster of an event post, party overrides and removals. `party` is the seats
 * a registration fills — 0 is a "ghost attendance" that stays on the email
 * label without taking a seat, and staff writes are exempt from the
 * capacity check members face.
 */

export interface RsvpRegistration {
  id: string;
  party: number;
  created_at: string;
  updated_at: string | null;
  member: {
    id: string;
    name: string | null;
    email: string;
    note: string | null;
    last_seen_at: string | null;
    avatar_image: string | null;
  };
}

export interface RsvpRosterResponse {
  rsvp: RsvpRegistration[];
  meta: {
    registrations: number;
    attendees: number;
  };
}

const rosterQueryKey = (postId: string) => ['rsvp-roster', postId];

export function useRsvpRoster(postId: string, { enabled = true }: { enabled?: boolean } = {}) {
  const fetchApi = useFetchApi();

  return useQuery({
    queryKey: rosterQueryKey(postId),
    queryFn: () => fetchApi<RsvpRosterResponse>(apiUrl(`/rsvp/${postId}/`)),
    enabled: Boolean(postId) && enabled,
  });
}

export function useSaveRsvpParty(postId: string) {
  const fetchApi = useFetchApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ memberId, party }: { memberId: string; party: number }) =>
      fetchApi(apiUrl(`/rsvp/${postId}/${memberId}/`), {
        method: 'PUT',
        body: JSON.stringify({ rsvp: [{ party }] }),
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: rosterQueryKey(postId) }),
  });
}

export function useRemoveRsvp(postId: string) {
  const fetchApi = useFetchApi();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ memberId }: { memberId: string }) =>
      fetchApi(apiUrl(`/rsvp/${postId}/${memberId}/`), { method: 'DELETE' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: rosterQueryKey(postId) }),
  });
}
