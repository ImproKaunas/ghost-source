import {addCreateDocumentOption} from '../../utils/add-create-document-option.js';
import type {ExportDOMOptions, ExportDOMOutput} from '../../export-dom.js';
import {removeSpaces, removeCodeWrappersFromHelpers, wrapReplacementStrings} from '../../utils/replacement-strings.js';
import {renderEmptyContainer} from '../../utils/render-empty-container.js';
import {ALL_MEMBERS_SEGMENT, renderWithVisibility} from '../../utils/visibility.js';

interface EmailNodeData {
    html: string;
}

interface RenderOptions extends ExportDOMOptions {}

// improkaunas.lt: on the web, email-only content is shown to signed-in members
// (a gated block stripped for visitors); post-gating fills in the replacement
// strings for the member viewing the post
const WEB_VISIBILITY = {
    web: {nonMember: false, memberSegment: ALL_MEMBERS_SEGMENT},
    email: {memberSegment: ALL_MEMBERS_SEGMENT}
};

export function renderEmailNode(node: EmailNodeData, options: RenderOptions = {}): ExportDOMOutput<'inner' | 'value'> {
    addCreateDocumentOption(options);
    const document = options.createDocument!();

    const html = node.html;

    if (!html) {
        return renderEmptyContainer(document);
    }

    const cleanedHtml = wrapReplacementStrings(removeCodeWrappersFromHelpers(removeSpaces(html),document));

    const element = document.createElement('div');
    element.innerHTML = cleanedHtml;

    // `type: 'inner'` will render only the innerHTML of the element
    // @see @tryghost/kg-lexical-html-renderer package
    const output = {element, type: 'inner' as const};

    if (options.target !== 'email') {
        return renderWithVisibility(output, WEB_VISIBILITY, options) as ExportDOMOutput<'value'>;
    }

    return output;
}
