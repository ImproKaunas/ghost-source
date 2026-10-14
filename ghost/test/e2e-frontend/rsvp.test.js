const assert = require('assert/strict');
const supertest = require('supertest');
const ObjectId = require('bson-objectid').default;
const { agentProvider, fixtureManager } = require('../utils/e2e-framework');
const DataGenerator = require('../utils/fixtures/data-generator');
const models = require('../../core/server/models');
const knex = require('../../core/server/data/db').knex;

async function createRsvpPost(slug, frontmatter = null) {
  const post = DataGenerator.forKnex.createPost({
    slug,
    status: 'published',
    email_recipient_filter: 'all',
  });
  await knex('posts').insert(post);

  let tag = await models.Tag.findOne({ slug: 'hash-rsvp' });
  if (!tag) {
    tag = await models.Tag.add({ name: '#rsvp' });
  }
  await knex('posts_tags').insert({
    id: ObjectId().toHexString(),
    post_id: post.id,
    tag_id: tag.id,
    sort_order: 0,
  });

  if (frontmatter) {
    await knex('posts_meta').insert({
      id: ObjectId().toHexString(),
      post_id: post.id,
      frontmatter,
    });
  }

  return post;
}

describe('RSVP frontend routes', function () {
  let membersAgent;
  let site;
  let memberCookie;

  beforeAll(async function () {
    membersAgent = await agentProvider.getMembersAPIAgent();
    await fixtureManager.init('members');
    site = supertest.agent(membersAgent.app);
    memberCookie = await membersAgent.loginAs('rsvp-member@example.com');
  });

  it('rejects requests without a member session', async function () {
    const res = await site.get('/rsvp/whatever/');
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'Unauthorized');
  });

  it('404s for posts that are not rsvp-enabled', async function () {
    const res = await site.get('/rsvp/no-such-event/').set('Cookie', memberCookie);
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'Not found');
  });

  it('supports the full rsvp add/remove flow, keeping the label in sync', async function () {
    const post = await createRsvpPost('e2e-event');

    let res = await site.get('/rsvp/e2e-event/').set('Cookie', memberCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: false, party: null });
    assert.equal(res.body.event.slug, 'e2e-event');
    assert.equal(res.body.event.maxParty, 1);
    assert.deepEqual(res.body.event.capacity, { isLimited: false, isFull: false, remaining: null });
    assert.equal(res.body.member.email, 'rsvp-member@example.com');

    res = await site.post('/rsvp/e2e-event/').set('Cookie', memberCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: true, party: 1 });

    // idempotent second add
    res = await site.post('/rsvp/e2e-event/').set('Cookie', memberCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: true, party: 1 });

    const rows = await knex('rsvp').where('post_id', post.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].party, 1);

    // the label projection exists for email targeting
    const label = await models.Label.findOne({ name: 'rsvp:e2e-event' });
    assert.ok(label, 'rsvp label should have been created');
    const count = await knex('members_labels').where('label_id', label.id).count('id as c').first();
    assert.equal(Number(count.c), 1);

    res = await site.delete('/rsvp/e2e-event/').set('Cookie', memberCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: false, party: null });

    assert.equal((await knex('rsvp').where('post_id', post.id)).length, 0);
    const after = await knex('members_labels').where('label_id', label.id).count('id as c').first();
    assert.equal(Number(after.c), 0);
  });

  it('enforces capacity from frontmatter', async function () {
    await createRsvpPost('e2e-full-event', JSON.stringify({ rsvp: { capacity: 1 } }));

    // another member takes the only spot
    const otherCookie = await membersAgent.loginAs('rsvp-other@example.com');
    let res = await site.post('/rsvp/e2e-full-event/').set('Cookie', otherCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: true, party: 1 });

    res = await site.get('/rsvp/e2e-full-event/').set('Cookie', memberCookie);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.event.capacity, { isLimited: true, isFull: true, remaining: 0 });

    res = await site.post('/rsvp/e2e-full-event/').set('Cookie', memberCookie);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Capacity reached');
    assert.equal(res.body.remaining, 0);
  });

  it('handles party registrations within capacity and maxParty', async function () {
    await createRsvpPost(
      'e2e-party-event',
      JSON.stringify({ rsvp: { capacity: 5, maxParty: 4 } }),
    );
    const otherCookie = await membersAgent.loginAs('rsvp-party-other@example.com');

    // a party of three
    let res = await site
      .post('/rsvp/e2e-party-event/')
      .set('Cookie', memberCookie)
      .send({ party: 3 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: true, party: 3 });
    assert.deepEqual(res.body.event.capacity, { isLimited: true, isFull: false, remaining: 2 });
    assert.equal(res.body.event.maxParty, 4);

    // the next party of three no longer fits...
    res = await site
      .post('/rsvp/e2e-party-event/')
      .set('Cookie', otherCookie)
      .send({ party: 3 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Capacity reached');
    assert.equal(res.body.remaining, 2);

    // ...but a pair does, filling the event
    res = await site
      .post('/rsvp/e2e-party-event/')
      .set('Cookie', otherCookie)
      .send({ party: 2 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: true, party: 2 });
    assert.deepEqual(res.body.event.capacity, { isLimited: true, isFull: true, remaining: 0 });

    // resizing an existing registration frees seats
    res = await site
      .post('/rsvp/e2e-party-event/')
      .set('Cookie', memberCookie)
      .send({ party: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.rsvp, { registered: true, party: 1 });
    assert.deepEqual(res.body.event.capacity, { isLimited: true, isFull: false, remaining: 2 });
  });

  it('rejects sizes outside 1..maxParty', async function () {
    await createRsvpPost('e2e-invalid-party-event', JSON.stringify({ rsvp: { maxParty: 4 } }));

    for (const party of [0, 7, 'three']) {
      const res = await site
        .post('/rsvp/e2e-invalid-party-event/')
        .set('Cookie', memberCookie)
        .send({ party });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'Invalid party');
    }

    assert.equal((await knex('rsvp').whereIn('post_id', function () {
      this.select('id').from('posts').where('slug', 'e2e-invalid-party-event');
    })).length, 0);
  });
});
