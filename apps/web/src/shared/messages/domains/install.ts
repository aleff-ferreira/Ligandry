// The 'install' words of the catalogue, registered when the first module that uses them loads (see ../index.ts).
import installMessages from '../../../../messages/install.json';
import { registerMessages } from '../index';

registerMessages(installMessages);
