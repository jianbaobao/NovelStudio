'use strict';
// AI 操作员：把页面结构喂给模型，让它决定下一步点哪里/填什么，循环执行到完成。
// 处理那些规则写不动的后台（多步向导、动态下拉、弹窗追问）。
const { sleep } = require('../util/core.js');
const { clickByText, locate, typeInto } = require('../browser/pagectl.js');

const SYSTEM = [
  '你是一个网页操作助手，正在操作小说平台作者后台的「创建作品」表单。',
  '每一步只能输出一个 JSON 动作，不要输出解释。可选动作：',
  '{"action":"click","text":"按钮上的文字"}',
  '{"action":"type","label":"字段名或占位符","value":"要填的内容","replace":true}',
  '{"action":"select","label":"下拉框前的标签文字","option":"要选的选项"}',
  '{"action":"wait","ms":1000}',
  '{"action":"done","note":"完成说明"}',
  '{"action":"fail","reason":"卡住原因"}',
  '规则：必填项要先填；「男频/女频」这类单选必须先于标签选择；下拉必须用 select，不要 type。',
  '如果已经提交成功或页面出现了书名+章节管理，输出 done。',
].join('\n');

function parseAction(text) {
  const s = String(text || '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return { action: 'fail', reason: '模型没有返回 JSON' };
  try {
    const o = JSON.parse(s.slice(i, j + 1));
    if (!o || typeof o !== 'object') return { action: 'fail', reason: 'JSON 不是对象' };
    if (!o.action) return { action: 'fail', reason: '缺少 action' };
    return o;
  } catch (e) {
    return { action: 'fail', reason: 'JSON 解析失败：' + e.message };
  }
}

class PageAgent {
  constructor(opts) {
    this.ai = opts.ai;
    this.driver = opts.driver;
    this.emit = opts.emit || function () {};
    this.steps = [];
  }

  /** 抓一份「模型能看懂」的页面结构 */
  async snapshot() {
    const cdp = this.driver.cdp;
    return cdp.eval('(function(){' +
      'function vis(e){var r=e.getBoundingClientRect();var s=getComputedStyle(e);return r.width>8&&r.height>8&&s.visibility!=="hidden"&&s.display!=="none";}' +
      'function t(e){return (e.textContent||"").replace(/\\s+/g," ").trim();}' +
      'var out={url:location.href,title:document.title,fields:[],buttons:[],selects:[],text:""};' +
      'var fs=document.querySelectorAll("input,textarea");' +
      'for(var i=0;i<fs.length;i++){var el=fs[i];if(!vis(el))continue;' +
      'var lab="";if(el.id){var l=document.querySelector("label[for=\\""+el.id+"\\"]");if(l)lab=t(l);}' +
      'if(!lab){var p=el.closest("[class*=item],[class*=field],[class*=form]");if(p)lab=t(p).slice(0,30);}' +
      'out.fields.push({label:lab,ph:el.getAttribute("placeholder")||"",value:String(el.value||"").slice(0,40),type:el.getAttribute("type")||el.tagName.toLowerCase()});}' +
      'var ss=document.querySelectorAll("[class*=select-view],[class*=select-trigger]");' +
      'for(var j=0;j<ss.length;j++){if(!vis(ss[j]))continue;var p2=ss[j].closest("[class*=item],[class*=field],[class*=form]");out.selects.push({label:p2?t(p2).slice(0,30):"",value:t(ss[j]).slice(0,20)});}' +
      'var bs=document.querySelectorAll("button,[role=button],a");' +
      'for(var k=0;k<bs.length;k++){if(!vis(bs[k]))continue;var bt=t(bs[k]);if(bt&&bt.length<=12)out.buttons.push(bt);}' +
      'out.text=(document.body?document.body.innerText:"").replace(/\\s+/g," ").slice(0,500);' +
      'return out;' +
      '})()').catch(function () { return null; });
  }

  async step(action) {
    const d = this.driver;
    if (action.action === 'click') {
      const hit = await clickByText(d.cdp, [action.text], { maxLen: 20 }).catch(function () { return ''; });
      await sleep(1200);
      return hit ? ('已点击「' + hit + '」') : ('没找到「' + action.text + '」');
    }
    if (action.action === 'type') {
      const kinds = { '书本名称': 'bookName', '作品名称': 'bookName', '主角名': 'protagonist', '简介': 'synopsis', '作品简介': 'synopsis' };
      let kind = '';
      const key = String(action.label || '');
      for (const k of Object.keys(kinds)) { if (key.indexOf(k) >= 0) { kind = kinds[k]; break; } }
      try {
        if (kind) await typeInto(d.cdp, kind, d.sel(kind), String(action.value || ''), { fast: true, clear: true, focusDelayMs: 120 });
        else {
          const ok = await d.cdp.eval('(function(label,val){' +
            'var fs=document.querySelectorAll("input,textarea");' +
            'for(var i=0;i<fs.length;i++){var el=fs[i];var ph=el.getAttribute("placeholder")||"";' +
            'if(ph.indexOf(label)>=0||label.indexOf(ph)>=0){el.focus();el.value=val;el.dispatchEvent(new Event("input",{bubbles:true}));return true;}}' +
            'return false;})(' + JSON.stringify(key) + ',' + JSON.stringify(String(action.value || '')) + ')').catch(function () { return false; });
          if (!ok) return '没找到字段「' + key + '」';
        }
        await sleep(400);
        return '已填「' + key + '」';
      } catch (e) { return '填写失败：' + e.message; }
    }
    if (action.action === 'select') {
      const r = await d.selectByLabel(action.label, [action.option]).catch(function (e) { return { ok: false, reason: e.message }; });
      if (!r.ok) {
        const idx = await d.cdp.eval('(function(label){var ss=document.querySelectorAll("[class*=select-view]");for(var i=0;i<ss.length;i++){var p=ss[i].closest("[class*=item],[class*=field]");if(p&&(p.textContent||"").indexOf(label)>=0)return i;}return -1;})(' + JSON.stringify(String(action.label || '')) + ')').catch(function () { return -1; });
        if (idx >= 0) {
          const r2 = await d.selectByIndex(idx, [action.option]).catch(function () { return { ok: false }; });
          return r2.ok ? ('已选「' + action.label + '」=「' + r2.picked + '」') : '下拉没选中';
        }
        return '没找到下拉「' + action.label + '」';
      }
      return '已选「' + action.label + '」=「' + r.picked + '」';
    }
    if (action.action === 'wait') { await sleep(Math.min(4000, Number(action.ms) || 1000)); return '等待完成'; }
    return '跳过：' + action.action;
  }

  /** 跑一个目标，最多 maxSteps 步；返回 {ok, steps, note} */
  async run(goal, maxSteps) {
    const limit = maxSteps || 12;
    for (let i = 0; i < limit; i++) {
      const snap = await this.snapshot();
      if (!snap) return { ok: false, steps: this.steps, note: '页面抓取失败' };
      const user = [
        '目标：' + goal,
        '当前页面：' + snap.url,
        '输入框：' + JSON.stringify(snap.fields),
        '下拉框：' + JSON.stringify(snap.selects),
        '可点按钮：' + JSON.stringify(snap.buttons.slice(0, 30)),
        '页面文字片段：' + snap.text,
        '已执行：' + JSON.stringify(this.steps.slice(-6)),
        '请输出下一步 JSON 动作。',
      ].join('\n');
      let reply = '';
      try {
        reply = await this.ai.chat({ system: SYSTEM, user: user, temperature: 0.2, maxTokens: 300 });
      } catch (e) {
        return { ok: false, steps: this.steps, note: 'AI 调用失败：' + e.message };
      }
      const act = parseAction(reply);
      if (act.action === 'done') { this.emit({ type: 'meta', text: 'AI 操作员：完成 — ' + (act.note || '') }); return { ok: true, steps: this.steps, note: act.note || '' }; }
      if (act.action === 'fail') { this.emit({ type: 'warn', text: 'AI 操作员放弃：' + act.reason }); return { ok: false, steps: this.steps, note: act.reason }; }
      const result = await this.step(act);
      this.steps.push({ act: act, result: result });
      this.emit({ type: 'meta', text: 'AI 操作员：' + JSON.stringify(act).slice(0, 80) + ' → ' + result });
      await sleep(600);
    }
    return { ok: false, steps: this.steps, note: '超过 ' + limit + ' 步仍未完成' };
  }
}

module.exports = { PageAgent, parseAction };
