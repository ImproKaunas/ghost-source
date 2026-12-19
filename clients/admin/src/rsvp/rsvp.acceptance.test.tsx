import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';

import {
  currentRoute,
  fakeAdminEndpoint,
  fakePosts,
  post,
  renderAdminApp,
} from '@test-utils/acceptance';
import type { RsvpRegistration, RsvpRosterResponse } from './use-rsvp';

const eventPost = (overrides = {}) =>
  post({
    title: 'Improvizacijos dirbtuvės',
    slug: 'improvizacijos-dirbtuves',
    status: 'published',
    published_at: '2026-10-01T18:00:00.000Z',
    frontmatter: JSON.stringify({ rsvp: { capacity: 14, maxParty: 3 } }),
    ...overrides,
  });

let registrationCount = 0;
const registration = (
  member: Partial<RsvpRegistration['member']> = {},
  overrides: Partial<Omit<RsvpRegistration, 'member'>> = {},
): RsvpRegistration => {
  registrationCount += 1;
  return {
    id: `registration-${registrationCount}`,
    party: 1,
    created_at: '2026-09-30T12:00:00.000Z',
    updated_at: null,
    ...overrides,
    member: {
      id: `member-${registrationCount}`,
      name: null,
      email: `member-${registrationCount}@example.com`,
      note: null,
      last_seen_at: null,
      avatar_image: null,
      ...member,
    },
  };
};

const roster = (registrations: RsvpRegistration[]): RsvpRosterResponse => ({
  rsvp: registrations,
  meta: {
    registrations: registrations.length,
    attendees: registrations.reduce((sum, row) => sum + row.party, 0),
  },
});

describe('RSVP events', () => {
  it('lists #rsvp posts with status, date and capacity', async () => {
    const posts = fakePosts([eventPost()]);
    await renderAdminApp('/rsvp');

    const row = page.getByTestId('rsvp-event-row');
    await expect.element(row).toBeVisible();
    await expect.element(row).toMatchTextContent('Improvizacijos dirbtuvės');
    await expect.element(row).toMatchTextContent('published');
    await expect.element(row).toMatchTextContent('14');

    // The screen asks only for event posts.
    expect(posts.lastRequest?.filter).toBe('tag:hash-rsvp');
  });

  it('shows the empty state when no event posts exist', async () => {
    fakePosts([]);
    await renderAdminApp('/rsvp');

    await expect.element(page.getByRole('heading', { name: 'No events found' })).toBeVisible();
  });

  it('opens an event: roster from the rsvp endpoint with per-registration sizes', async () => {
    const event = eventPost();
    fakePosts([event]);
    fakeAdminEndpoint(
      'GET',
      `/rsvp/${event.id}/`,
      roster([
        registration({ name: 'Jonas Jonaitis', email: 'jonas@example.com', note: 'vegetaras' }),
        registration({ name: 'Greta Gretaitė', email: 'greta@example.com' }, { party: 3 }),
      ]),
    );
    await renderAdminApp(`/rsvp/${event.id}`);

    const rows = page.getByTestId('rsvp-member-row');
    await expect.element(rows.first()).toBeVisible();
    await expect.element(rows.first()).toMatchTextContent('Jonas Jonaitis');
    await expect.element(rows.first()).toMatchTextContent('vegetaras');
    await expect.element(page.getByLabelText('Party size of Greta Gretaitė')).toHaveValue(3);

    // the header sums seats across parties: 1 + 3
    const table = page.getByTestId('rsvp-members-table');
    await expect.element(table).toMatchTextContent('Name (2)');
    await expect.element(table).toMatchTextContent('Seats (4)');

    // The settings sidebar is toggleable (as in the editor) and carries the stored settings.
    await page.getByRole('button', { name: 'Event settings' }).click();
    await expect.element(page.getByLabelText('Maximum attendees')).toHaveValue(14);
    await expect.element(page.getByLabelText('Max party size')).toHaveValue(3);
    await page.getByRole('button', { name: 'Event settings' }).click();
    await expect.element(page.getByTestId('rsvp-event-settings')).not.toBeInTheDocument();
  });

  it('saves settings through the frontmatter endpoint', async () => {
    const event = eventPost();
    fakePosts([event]);
    fakeAdminEndpoint('GET', `/rsvp/${event.id}/`, roster([]));
    const frontmatter = fakeAdminEndpoint('PUT', `/frontmatter/${event.id}/`, {});
    await renderAdminApp(`/rsvp/${event.id}`);

    await page.getByRole('button', { name: 'Event settings' }).click();
    await page.getByLabelText('Maximum attendees').fill('20');
    await page.getByLabelText('Max party size').fill('5');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect.poll(() => frontmatter.requests.length).toBe(1);
    const body = frontmatter.lastRequest?.body as { frontmatter: [{ frontmatter: string }] };
    expect(JSON.parse(body.frontmatter[0].frontmatter)).toEqual({
      rsvp: { capacity: 20, maxParty: 5 },
    });
  });

  it('resizes a registration through the rsvp endpoint', async () => {
    const event = eventPost();
    fakePosts([event]);
    const attendee = registration({ name: 'Jonas Jonaitis', email: 'jonas@example.com' });
    fakeAdminEndpoint('GET', `/rsvp/${event.id}/`, roster([attendee]));
    const resize = fakeAdminEndpoint('PUT', `/rsvp/${event.id}/${attendee.member.id}/`, {
      rsvp: [{ ...attendee, party: 2 }],
    });
    await renderAdminApp(`/rsvp/${event.id}`);

    await page.getByLabelText('Party size of Jonas Jonaitis').fill('2');

    await expect.poll(() => resize.requests.length).toBe(1);
    expect(resize.lastRequest?.body).toEqual({ rsvp: [{ party: 2 }] });
  });

  it('removes a registration through the rsvp endpoint', async () => {
    const event = eventPost();
    fakePosts([event]);
    const attendee = registration({ name: 'Jonas Jonaitis', email: 'jonas@example.com' });
    fakeAdminEndpoint('GET', `/rsvp/${event.id}/`, roster([attendee]));
    const remove = fakeAdminEndpoint('DELETE', `/rsvp/${event.id}/${attendee.member.id}/`, {});
    await renderAdminApp(`/rsvp/${event.id}`);

    await page.getByRole('button', { name: 'Remove Jonas Jonaitis' }).click();

    await expect.poll(() => remove.requests.length).toBe(1);
  });

  it('navigates from the list to the event page', async () => {
    const event = eventPost();
    fakePosts([event]);
    fakeAdminEndpoint('GET', `/rsvp/${event.id}/`, roster([]));
    await renderAdminApp('/rsvp');

    await page.getByRole('link', { name: 'Improvizacijos dirbtuvės', exact: true }).click();
    await expect.poll(currentRoute).toBe(`/rsvp/${event.id}`);
  });
});
