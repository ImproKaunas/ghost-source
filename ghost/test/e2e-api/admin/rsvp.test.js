const assert = require('assert/strict');
const ObjectId = require('bson-objectid').default;
const { agentProvider, fixtureManager } = require('../../utils/e2e-framework');
const DataGenerator = require('../../utils/fixtures/data-generator');
const models = require('../../../core/server/models');
const knex = require('../../../core/server/data/db').knex;

async function createRsvpPost(slug, frontmatter = null) {
  const post = DataGenerator.forKnex.createPost({
    slug,
    status: 'published',
    email_recipient_filter: 'all',
  });
  await knex('posts').insert(post);

  if (frontmatter) {
    await knex('posts_meta').insert({
      id: ObjectId().toHexString(),
      post_id: post.id,
      frontmatter,
    });
  }

  return post;
}

async function createMember(email) {
  const member = await models.Member.add({
    email,
    name: email.split('@')[0],
    email_disabled: false,
  });
  return member.toJSON();
}

async function memberLabelNames(memberId) {
  const member = await models.Member.findOne({ id: memberId }, { withRelated: ['labels'] });
  return member
    .related('labels')
    .toJSON()
    .map((label) => label.name);
}

describe('RSVP Admin API', function () {
  let agent;

  beforeAll(async function () {
    agent = await agentProvider.getAdminAPIAgent();
    await fixtureManager.init();
    await agent.loginAsOwner();
  });

  it('manages a roster end to end: upsert, browse, resize, remove', async function () {
    const post = await createRsvpPost('admin-roster-event');
    const anna = await createMember('admin-anna@example.com');
    const bernard = await createMember('admin-bernard@example.com');

    // staff registers two members, one with a party of three
    await agent
      .put(`rsvp/${post.id}/${anna.id}/`)
      .body({ rsvp: [{ party: 3 }] })
      .expectStatus(200);
    await agent
      .put(`rsvp/${post.id}/${bernard.id}/`)
      .body({ rsvp: [{ party: 1 }] })
      .expectStatus(200);

    // both got the projection label
    assert.ok((await memberLabelNames(anna.id)).includes('rsvp:admin-roster-event'));
    assert.ok((await memberLabelNames(bernard.id)).includes('rsvp:admin-roster-event'));

    // the roster lists registrations with their members and seat totals
    let res = await agent.get(`rsvp/${post.id}/`).expectStatus(200);
    assert.equal(res.body.rsvp.length, 2);
    assert.deepEqual(res.body.meta, { registrations: 2, attendees: 4 });
    const annaRow = res.body.rsvp.find((row) => row.member.email === 'admin-anna@example.com');
    assert.equal(annaRow.party, 3);
    assert.equal(annaRow.member.name, 'admin-anna');
    assert.ok('avatar_image' in annaRow.member);

    // resize to a ghost attendance: emailable, but no seat
    res = await agent.put(`rsvp/${post.id}/${anna.id}/`).body({ rsvp: [{ party: 0 }] }).expectStatus(200);
    assert.equal(res.body.rsvp[0].party, 0);
    res = await agent.get(`rsvp/${post.id}/`).expectStatus(200);
    assert.deepEqual(res.body.meta, { registrations: 2, attendees: 1 });
    assert.ok((await memberLabelNames(anna.id)).includes('rsvp:admin-roster-event'));

    // removal deletes the row and the label membership
    await agent.delete(`rsvp/${post.id}/${anna.id}/`).expectStatus(204);
    res = await agent.get(`rsvp/${post.id}/`).expectStatus(200);
    assert.deepEqual(res.body.meta, { registrations: 1, attendees: 1 });
    assert.ok(!(await memberLabelNames(anna.id)).includes('rsvp:admin-roster-event'));
  });

  it('ignores capacity: staff may oversell on purpose', async function () {
    const post = await createRsvpPost(
      'admin-oversell-event',
      JSON.stringify({ rsvp: { capacity: 1 } }),
    );
    const member = await createMember('admin-oversell@example.com');

    await agent.put(`rsvp/${post.id}/${member.id}/`).body({ rsvp: [{ party: 5 }] }).expectStatus(200);

    const res = await agent.get(`rsvp/${post.id}/`).expectStatus(200);
    assert.deepEqual(res.body.meta, { registrations: 1, attendees: 5 });
  });

  it('saves event settings through the frontmatter endpoint', async function () {
    // the admin UI's Event settings sidebar PUTs here; the api-framework
    // requires the docName root as an array of rows
    const post = await createRsvpPost('frontmatter-put-event');
    const frontmatter = JSON.stringify({ rsvp: { capacity: 20, maxParty: 9 } });

    await agent
      .put(`frontmatter/${post.id}/`)
      .body({ frontmatter: [{ frontmatter }] })
      .expectStatus(200);

    const row = await knex('posts_meta').where('post_id', post.id).first();
    assert.equal(row.frontmatter, frontmatter);
  });

  it('validates the party and the resources', async function () {
    const post = await createRsvpPost('admin-validation-event');
    const member = await createMember('admin-validation@example.com');

    // no upper bound: staff may set any party the event's settings allow
    await agent.put(`rsvp/${post.id}/${member.id}/`).body({ rsvp: [{ party: 11 }] }).expectStatus(200);
    await agent.put(`rsvp/${post.id}/${member.id}/`).body({ rsvp: [{ party: -1 }] }).expectStatus(422);
    await agent.put(`rsvp/${post.id}/${member.id}/`).body({ rsvp: [{ party: '2' }] }).expectStatus(422);
    await agent
      .put(`rsvp/${ObjectId().toHexString()}/${member.id}/`)
      .body({ rsvp: [{ party: 1 }] })
      .expectStatus(404);
    await agent
      .put(`rsvp/${post.id}/${ObjectId().toHexString()}/`)
      .body({ rsvp: [{ party: 1 }] })
      .expectStatus(404);
    await agent.get(`rsvp/${ObjectId().toHexString()}/`).expectStatus(404);
  });
});
