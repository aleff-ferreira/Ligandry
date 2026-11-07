// The 'engines' words of the catalogue, registered when the first module that uses them loads (see ../index.ts).
import enginesMessages from '../../../../messages/engines.json';
import { registerMessages } from '../index';

registerMessages(enginesMessages);
