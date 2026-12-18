// The hosted workstation's pages (`/submissions`, `/operator`) and the component that tells the shell who is signed in. Nothing imports this folder statically: the routes
// import it on demand, inside the branch of the build flag, so a local build folds the branch away and has none of the consoles or of the gateway's endpoints in it.
export { HostedSession } from './HostedSession';
export { OperatorPage } from './OperatorPage';
export { SubmissionsPage } from './SubmissionsPage';
