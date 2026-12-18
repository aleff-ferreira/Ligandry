// The 'results' words of the catalogue, registered when the first module that uses them loads (see ../index.ts). `?whole` is the domain without the sections that only
// the modules that declare them carry (the CABS-flex, estimate, approval and hosted pages; SECTION_ONLY in vite/message-domains.ts).
import resultsMessages from '../../../../messages/results.json?whole';
import { registerMessages } from '../index';

registerMessages(resultsMessages);
