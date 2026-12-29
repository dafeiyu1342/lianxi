import test from 'node:test'
import assert from 'node:assert/strict'
import {crc32} from 'node:zlib'
import {encodeTransfer,decodeTransfer,cleanPng,MAX_TRANSFER_BYTES} from '../panel/src/portable-format.js'

const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const profile={type:'profile',kind:'user',field:'习惯',value:'午后散步',project:null,pinned:false}
const note={type:'note',at:1700000000000,book:'随想',title:'篱边',text:'说给风听。\n一只蝴蝶落在藤架上。',favorite:true,pinned:false}
const painting={type:'painting',at:1700000000001,png:image,favorite:false}

test('跨机清单保持顺序，校验实际内容及版本，不接受重复键、截断或未知格式',()=>{
  const data=[profile,note,painting]
  const buf=encodeTransfer(data)
  assert.deepEqual(decodeTransfer(buf),data)
  assert.equal(MAX_TRANSFER_BYTES,32*1024*1024)
  const encoded=buf.toString()
  for (const bad of [encoded.slice(0,-2),encoded.replace('蝴蝶','蜻蜓'),encoded.replace('"version":1','"version":2'),
    encoded.replace('"version":1','"version":1,"version":1'),encoded.replace('"version":1','"extra":true,"version":1')]) {
    assert.throws(()=>decodeTransfer(Buffer.from(bad)))
  }
  assert.throws(()=>decodeTransfer(Buffer.alloc(MAX_TRANSFER_BYTES+1)))
})

test('不允许混入凭据、身份字段、角色指令、聊天导出或来源授权',()=>{
  for (const row of [
    {...profile,field:'姓名'}, {...profile,field:'称呼'}, {...profile,project:'月光'},
    {...profile,kind:'other'},{...profile,kind:'project'},{...profile,proof:{}},{...profile,field:'家庭住址'},
    {...note,text:'访问令牌是本次测试的替代数据'},{...note,text:'小鸟'.repeat(119)+'密\n码：仅为测试'},
    {...note,title:'令牌 token'},{...note,source:'lianxi'},{...note,text:'用户：这是原话\n鲢汐：这是一段消息'},
    {...note,text:'第一行\n<script>脚本</script>'},{...note,text:'前'.repeat(20001)},{...note,title:''},
    {...note,title:'重复\n标题'},{...note,text:'未配对\ud800'},{...note,at:Infinity},{...note,book:'\t'},
    {...painting,png:image.slice(0,-1)},{...painting,png:'invalid'},{...painting,artist:{}},{...painting,url:'example'},
  ]) assert.throws(()=>encodeTransfer([row]),undefined,JSON.stringify(row).slice(0,180))
  for (const bad of [[],Array(201).fill(profile),Array(201).fill(painting),Array(201).fill(note),
    [{...note,text:'一'.repeat(10001)},{...note,text:'二'.repeat(10000)}]]) assert.throws(()=>encodeTransfer(bad))
})

test('画作留念剔除扩展块，迁移包不接受未清理的图片或损坏的数据',()=>{
  const png=Buffer.from(image,'base64')
  const text=Buffer.from('tEXtcomment\0sensitive')
  const block=Buffer.alloc(text.length+8)
  block.writeUInt32BE(text.length-4)
  text.copy(block,4)
  block.writeUInt32BE(crc32(text),4+text.length)
  const annotated=Buffer.concat([png.subarray(0,33),block,png.subarray(33)])
  assert.equal(cleanPng(annotated).toString('base64'),image)
  assert.throws(()=>encodeTransfer([{...painting,png:annotated.toString('base64')}]))
  annotated[45]^=1
  assert.equal(cleanPng(annotated),null)
  assert.equal(cleanPng(Buffer.from('title')),null)
})

test('渠道标记出现在后续行、靠近正文或使用全角字符时同样不导出',()=>{
  for (const text of ['Web：合成甲','摘录\nWeb：合成甲\nOneBot：合成乙','序言\nＱＱ：问候','手记 OneBot: 回复']) {
    assert.throws(()=>encodeTransfer([{...note,text}]))
  }
  assert.ok(encodeTransfer([{...note,text:'今天我看了 Web 展览。'}]))
})
