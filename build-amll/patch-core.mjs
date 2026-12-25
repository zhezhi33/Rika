import assert from "node:assert/strict";
export function patchCore(oldCore){
const edit=(s,fn)=>{const r=(x,y)=>{const normalized=s.replace(/\r\n/g,'\n');const needle=x.replace(/\r\n/g,'\n');assert.equal(normalized.split(needle).length,2,'expected one occurrence: '+x);s=normalized.replace(needle,()=>y.replace(/\r\n/g,'\n'));};fn(r);return s;};
const core=edit(oldCore,r=>{
  // For each group's visibility check use the existing index maintained by rebuildLyricView.
  // Validate membership to preserve original behavior for stale groups; no linear scan in steady state.
  r('const index = this.lyricPlayer.currentLyricGroups.indexOf(this);',
    'const groups = this.lyricPlayer.currentLyricGroups;\n\t\tconst mappedIndex = this.lyricPlayer.lyricGroupIndexMap.get(this);\n\t\tconst index = groups[mappedIndex] === this ? mappedIndex : groups.indexOf(this);');
  r('const myIndex = groups.indexOf(this);',
    'const mappedIndex = this.lyricPlayer.lyricGroupIndexMap.get(this);\n\t\t\tconst myIndex = groups[mappedIndex] === this ? mappedIndex : groups.indexOf(this);');
  r('commitChanges() {\n\t\tif (!this.isInRenderRange()) return;',
    'commitChanges(inRenderRange = this.isInRenderRange()) {\n\t\tif (!inRenderRange) return;');
  r('this.show();\n\t\t\tsuper.commitChanges();','this.show();\n\t\t\tsuper.commitChanges(true);');
  // A snapped spring has zero velocity/acceleration and a constant solver. Its clock
  // still advances; delayed changes and non-finite values use the unmodified path.
  r('currentSolver;\n\tgetV;','currentSolver;\n\tatRest = true;\n\tgetV;');
  r('resetSolver() {\n\t\tconst curV = this.getV(this.currentTime);','resetSolver() {\n\t\tthis.atRest = false;\n\t\tconst curV = this.getV(this.currentTime);');
  r('arrived() {\n\t\treturn Math.abs(this.targetPosition', 'arrived() {\n\t\tif (this.atRest && Number.isFinite(this.targetPosition) && this.queueParams === void 0 && this.queuePosition === void 0) return true;\n\t\treturn Math.abs(this.targetPosition');
  r('setPosition(targetPosition) {\n\t\tthis.targetPosition = targetPosition;', 'setPosition(targetPosition) {\n\t\tthis.atRest = true;\n\t\tthis.targetPosition = targetPosition;');
  r('this.currentTime += dt;\n\t\tthis.currentPosition = this.currentSolver(this.currentTime);','this.currentTime += dt;\n\t\tif (this.atRest && Number.isFinite(this.targetPosition) && this.queueParams === void 0 && this.queuePosition === void 0) return;\n\t\tthis.currentPosition = this.currentSolver(this.currentTime);');
  // The caller checks arrival before advancing; update checks again after advancing.
  // Reuse the previous post-update answer until any spring state is mutated.
  r('atRest = true;\n\tgetV;', 'atRest = true;\n\tarrivalCache;\n\tgetV;');
  r('resetSolver() {\n\t\tthis.atRest = false;', 'resetSolver() {\n\t\tthis.arrivalCache = void 0;\n\t\tthis.atRest = false;');
  r('setPosition(targetPosition) {\n\t\tthis.atRest = true;', 'setPosition(targetPosition) {\n\t\tthis.arrivalCache = void 0;\n\t\tthis.atRest = true;');
  r('return Math.abs(this.targetPosition - this.currentPosition) < .01 && Math.abs(this.getV(this.currentTime)) < .01 && Math.abs(this.getV2(this.currentTime)) < .01 && this.queueParams === void 0 && this.queuePosition === void 0;',
    'if (this.arrivalCache !== void 0) return this.arrivalCache;\n\t\treturn this.arrivalCache = Math.abs(this.targetPosition - this.currentPosition) < .01 && Math.abs(this.getV(this.currentTime)) < .01 && Math.abs(this.getV2(this.currentTime)) < .01 && this.queueParams === void 0 && this.queuePosition === void 0;');
  r('this.currentPosition = this.currentSolver(this.currentTime);\n\t\tif (this.queueParams)', 'this.arrivalCache = void 0;\n\t\tthis.currentPosition = this.currentSolver(this.currentTime);\n\t\tif (this.queueParams)');
  r('updateParams(params, delay = Duration.ZERO) {\n\t\tconst delaySecs', 'updateParams(params, delay = Duration.ZERO) {\n\t\tthis.arrivalCache = void 0;\n\t\tconst delaySecs');
  r('setTargetPosition(targetPosition, delay = Duration.ZERO) {\n\t\tconst delaySecs', 'setTargetPosition(targetPosition, delay = Duration.ZERO) {\n\t\tthis.arrivalCache = void 0;\n\t\tconst delaySecs');

});

return core;
}
