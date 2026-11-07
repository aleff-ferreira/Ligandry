// The 'results' words of the catalogue, registered when the first module that uses them loads (see ../index.ts).
import resultsMessages from '../../../../messages/results.json';
import { registerMessages } from '../index';

registerMessages(resultsMessages);
