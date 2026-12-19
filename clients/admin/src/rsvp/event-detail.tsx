import React, { useState } from 'react';
import { AdminLink } from '@/shared/admin-link';
import { Box, Container, Stack, Text } from '@tryghost/shade/primitives';
import {
  Avatar,
  Button,
  EmptyIndicator,
  Input,
  Label,
  LoadingIndicator,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tryghost/shade/components';
import { ListPage } from '@tryghost/shade/page-templates';
import { LucideIcon } from '@tryghost/shade/utils';
import { PageHeader } from '@tryghost/shade/patterns';
import { toast } from 'sonner';
import { useParams, useQueryClient } from '@tryghost/admin-x-framework';
import { useFetchApi } from '@tryghost/admin-x-framework/hooks';
import { apiUrl } from '@tryghost/admin-x-framework/helpers';
import { useBrowsePosts, postsDataType } from '@tryghost/admin-x-framework/api/posts';
import { memberAvatarProps } from '@/members/member-format';
import { parseRsvpSettings, type RsvpPost, type RsvpSettings } from './frontmatter';
import {
  useRemoveRsvp,
  useRsvpRoster,
  useSaveRsvpParty,
  type RsvpRegistration,
} from './use-rsvp';

const lastSeen = (registration: RsvpRegistration) =>
  registration.member.last_seen_at
    ? new Date(registration.member.last_seen_at).toLocaleDateString('lt-LT')
    : '';

/**
 * Event settings sidebar (capacity, max party size, label), toggleable like
 * the post editor's settings pane; values persist as `{rsvp: {...}}` JSON
 * through the fork's staff-only PUT /frontmatter/:id endpoint.
 */
const EventSettingsSidebar: React.FC<{ post: RsvpPost; initial: RsvpSettings }> = ({
  post,
  initial,
}) => {
  const fetchApi = useFetchApi();
  const queryClient = useQueryClient();
  const [capacity, setCapacity] = useState(initial.capacity?.toString() ?? '');
  const [maxParty, setMaxParty] = useState(initial.maxParty?.toString() ?? '');
  const [label, setLabel] = useState(initial.label ?? '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const rsvp: RsvpSettings = {};
    if (capacity.trim() !== '') {
      rsvp.capacity = Number(capacity);
    }
    if (maxParty.trim() !== '') {
      rsvp.maxParty = Number(maxParty);
    }
    if (label.trim() !== '') {
      rsvp.label = label.trim();
    }
    setSaving(true);
    try {
      await fetchApi(apiUrl(`/frontmatter/${post.id}/`), {
        method: 'PUT',
        // api-framework edit bodies need the docName root as an array of rows
        body: JSON.stringify({ frontmatter: [{ frontmatter: JSON.stringify({ rsvp }) }] }),
      });
      await queryClient.invalidateQueries({ queryKey: [postsDataType] });
      toast.success('Event settings saved');
    } catch {
      toast.error('Failed to save event settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside
      aria-label="Event settings"
      className="w-80 shrink-0 overflow-y-auto border-l border-border bg-sidebar max-[500px]:w-full"
      data-testid="rsvp-event-settings"
    >
      <Box className="px-5 py-4">
        <Text as="h2" size="lg" weight="semibold">
          Event settings
        </Text>
      </Box>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Stack className="px-5 py-4" gap="sm">
          <Label htmlFor="rsvp-capacity">Maximum attendees</Label>
          <Input
            id="rsvp-capacity"
            min="0"
            placeholder="∞"
            type="number"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
          />
        </Stack>
        <Stack className="px-5 py-4" gap="sm">
          <Label htmlFor="rsvp-max-party">Max party size</Label>
          <Input
            id="rsvp-max-party"
            min="1"
            placeholder="1"
            type="number"
            value={maxParty}
            onChange={(e) => setMaxParty(e.target.value)}
          />
        </Stack>
        <Stack className="px-5 py-4" gap="sm">
          <Label htmlFor="rsvp-label">RSVP label</Label>
          <Input
            id="rsvp-label"
            placeholder={`rsvp:${post.slug}`}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </Stack>
        <Stack className="px-5 py-4" gap="sm">
          <Button disabled={saving} type="submit">
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </Stack>
      </form>
    </aside>
  );
};

/**
 * Inline editor for a registration's party. Saves as the value changes
 * (every write is an idempotent upsert) and falls back to the stored party
 * on blur when the field holds something unsendable. Size 0 is a "ghost
 * attendance": on the email label without filling a seat.
 */
const PartyCell: React.FC<{ postId: string; registration: RsvpRegistration }> = ({
  postId,
  registration,
}) => {
  const save = useSaveRsvpParty(postId);
  const [value, setValue] = useState(registration.party.toString());

  // Follow the stored party when it changes (save round-trip, refetch) —
  // adjusted during render rather than in an effect, as React recommends.
  const [syncedParty, setSyncedParty] = useState(registration.party);
  if (registration.party !== syncedParty) {
    setSyncedParty(registration.party);
    setValue(registration.party.toString());
  }

  const commit = (raw: string) => {
    if (raw.trim() === '') {
      // mid-edit (cleared to retype) — Number('') would be a ghost attendance
      return;
    }
    const party = Number(raw);
    if (!Number.isInteger(party) || party < 0 || party === registration.party) {
      return;
    }
    save.mutate(
      { memberId: registration.member.id, party },
      { onError: () => toast.error('Failed to update party size') },
    );
  };

  return (
    <Input
      aria-label={`Party size of ${registration.member.name || registration.member.email}`}
      className="w-18"
      min="0"
      type="number"
      value={value}
      onBlur={() => setValue(registration.party.toString())}
      onChange={(e) => {
        setValue(e.target.value);
        commit(e.target.value);
      }}
    />
  );
};

/** One RSVP event (local fork feature): its registration roster and settings. */
const EventDetail: React.FC = () => {
  const { postId = '' } = useParams<{ postId: string }>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { data: postData, isLoading: postLoading } = useBrowsePosts({
    searchParams: { filter: `id:'${postId}'`, limit: '1' },
  });
  const post = postData?.posts[0];

  const { data: rosterData, isLoading: rosterLoading } = useRsvpRoster(postId, {
    enabled: Boolean(post),
  });
  const removeRsvp = useRemoveRsvp(postId);
  const registrations = rosterData?.rsvp ?? [];

  if (postLoading || (post && rosterLoading)) {
    return (
      <div className="flex size-full items-center justify-center">
        <LoadingIndicator size="lg" />
      </div>
    );
  }

  if (!post) {
    return (
      <div className="flex size-full items-center justify-center">
        <EmptyIndicator title="Event not found">
          <LucideIcon.Ticket />
        </EmptyIndicator>
      </div>
    );
  }

  return (
    <Box className="flex size-full">
      <Box className="min-w-0 flex-1">
        <Container className="relative flex h-full flex-col" size="page">
          <ListPage data-testid="rsvp-event-page">
            <ListPage.Header>
              <PageHeader blurredBackground={false} sticky={false}>
                <PageHeader.Left>
                  <div className="flex flex-col">
                    <AdminLink
                      className="text-sm text-muted-foreground hover:underline"
                      to="/rsvp"
                    >
                      ← Events
                    </AdminLink>
                    <PageHeader.Title>{post.title}</PageHeader.Title>
                  </div>
                </PageHeader.Left>
                <PageHeader.Actions>
                  <PageHeader.ActionGroup>
                    <PageHeader.Action
                      aria-expanded={settingsOpen}
                      label="Event settings"
                      iconOnly
                      onClick={() => setSettingsOpen((open) => !open)}
                    >
                      <LucideIcon.PanelRight />
                    </PageHeader.Action>
                  </PageHeader.ActionGroup>
                </PageHeader.Actions>
              </PageHeader>
            </ListPage.Header>
            <ListPage.Body>
              {!registrations.length ? (
                <div className="flex flex-1 items-center justify-center">
                  <EmptyIndicator title="No attendees yet">
                    <LucideIcon.Users />
                  </EmptyIndicator>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto px-4">
                  <Table data-testid="rsvp-members-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name ({rosterData?.meta.registrations ?? 0})</TableHead>
                        <TableHead>Seats ({rosterData?.meta.attendees ?? 0})</TableHead>
                        <TableHead>Notes</TableHead>
                        <TableHead>Last active</TableHead>
                        <TableHead className="sr-only">Remove</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {registrations.map((registration) => (
                        <TableRow key={registration.id} data-testid="rsvp-member-row">
                          <TableCell>
                            <div className="flex min-w-0 items-center gap-3">
                              <Avatar
                                className="size-8 min-w-8"
                                {...memberAvatarProps(registration.member)}
                                src={registration.member.avatar_image ?? undefined}
                              />
                              <div className="min-w-0">
                                <AdminLink
                                  className="font-semibold hover:underline"
                                  to={`/members/${registration.member.id}`}
                                >
                                  {registration.member.name || registration.member.email}
                                </AdminLink>
                                {registration.member.name ? (
                                  <div className="text-sm text-muted-foreground">
                                    {registration.member.email}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <PartyCell postId={postId} registration={registration} />
                          </TableCell>
                          <TableCell className="max-w-96 truncate text-sm whitespace-pre-line">
                            {registration.member.note}
                          </TableCell>
                          <TableCell>{lastSeen(registration)}</TableCell>
                          <TableCell className="text-right">
                            <Button
                              aria-label={`Remove ${
                                registration.member.name || registration.member.email
                              }`}
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                removeRsvp.mutate(
                                  { memberId: registration.member.id },
                                  {
                                    onError: () => toast.error('Failed to remove registration'),
                                  },
                                )
                              }
                            >
                              <LucideIcon.Trash2 className="size-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </ListPage.Body>
          </ListPage>
        </Container>
      </Box>
      {settingsOpen ? (
        <EventSettingsSidebar
          key={post.updated_at ?? post.id}
          initial={parseRsvpSettings(post)}
          post={post}
        />
      ) : null}
    </Box>
  );
};

export default EventDetail;
