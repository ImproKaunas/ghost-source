const models = require('../../models');

/** @type {import('@tryghost/api-framework').Controller} */
const controller = {
    docName: 'frontmatter',

    edit: {
        headers: {
            cacheInvalidate: false
        },
        options: [
            'id'
        ],
        data: [
            'frontmatter'
        ],
        validation: {
            options: {
                id: { required: true }
            }
        },
        permissions: {
            docName: 'posts',
            method: 'edit'
        },
        async query(frame) {
            // canonical api-framework body: {frontmatter: [{frontmatter}]}
            await models.Post.edit({
                id: frame.options.id,
                posts_meta: {
                    frontmatter: frame.data.frontmatter[0].frontmatter
                }
            }, {
                withRelated: ['posts_meta'],
                id: frame.options.id
            });
        }
    }
};

module.exports = controller; 