// Importing this module registers every job type with the engine.
import './patch';
import './container';
import './helper';
// Item 16.2: script jobs, and "script" as a kind of work schedules can run.
import '../services/scripts';
// Item 56: the app's update of itself.
import './self-update';
