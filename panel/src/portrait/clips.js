// 仅登记逐段对照原画、确认身份与动作的静音成片。未审核的文件不提供播放地址。
// 键为原画编号，image 和 video 分别是同号 JPG 与 MP4 的完整 SHA-256。
export const CLIPS = Object.freeze({
  '01': Object.freeze({
    width: 720, height: 1280,
    image: 'e0e4d7cfda8c5c6f62f675a7c56a73e5d3595b8c0a6e43296a904538f440dd10',
    video: '53de2304d6e5cbe42588ac107221d09d406c78933756446ca45e21760d915021',
  }),
  '02': Object.freeze({
    width: 720, height: 1280,
    image: '95395f9aa957ad5360f7091554d1d060095a7557663b5baeb43f318cc2d408fb',
    video: '17222525f431927c2f41a905ad1d98d6fb3eb05fac9eebf60e957919f3811e28',
  }),
  '03': Object.freeze({
    width: 768, height: 1152,
    image: '2f1ad3e3a7ce8636390d69125a59b34304fb46337a35941e68931b9107d2da38',
    video: 'e2ea7a88430c91214d5cc84366dcbe73ecc14421c6a2c7bdd50fa7dba3bd6fab',
  }),
  '05': Object.freeze({
    width: 720, height: 1280,
    image: '947a4eed1845b339b19eb5e85e2c899aaac28cbe57aeaf1ff77565a9ff4670f1',
    video: '7f246406a2933e70453b405f23b3aed3f03e2aedc9eb0bde5cb5358ad942388d',
  }),
  '06': Object.freeze({
    width: 720, height: 1280,
    image: '4a8b6a751bd0d923ac5304b94e9e4795f2905f8cbacd715ea290c33926839ca1',
    video: '211b3ae4c443ada0726cff0755d53cb519f33a3aa21d63788374188891a1c61d',
  }),
  '07': Object.freeze({
    width: 720, height: 1280,
    image: 'db8534a575620a9899b91f09784d4cae0ad7315069ab0d256720fbf0437662b4',
    video: 'b18ed5ff3df5b44a4254f2731a841daf4f99274ee236a7afe8b96aa162f0ac36',
  }),
  '08': Object.freeze({
    width: 720, height: 1280,
    image: '85bb26cfc7958cf55257708da7355e18d81723f1a26928fda4100ba60c9a2abb',
    video: 'f07ad92be3889c7e000a58ddefc3b0259aecf845ba28d33a18b7510254c1ec68',
  }),
  '09': Object.freeze({
    width: 720, height: 1280,
    image: '6088c3f66505136056a8fc7fd8121e2e751180e4d1e155add21f609f89efca46',
    video: 'b58af3f018bb641238a9091bf8faaf17ffc48038d229bebf586ffcd39819f26a',
  }),
  '10': Object.freeze({
    width: 864, height: 720,
    image: 'e5e333a5926ec8647d99df91c2dbc516dca833bb1528d55db6e33016da8ef5d2',
    video: '52a927b0cf7c9950cb334c9108bcbad4c73b1f253f468bb04c1c6db2e2c331b6',
  }),
  '11': Object.freeze({
    width: 720, height: 1280,
    image: 'b8717a31879ecde98bf1b3b7a6e3c257613a879d01bc2cc26930bba2cbce166d',
    video: 'd0007f02a82f6dd8d8385b6fdf6f8e46b6798a4941182f83e97133bbdb77b3f7',
  }),
})

export function clipName(id) {
  if (typeof id !== 'string' || !/^\d{2}$/.test(id) || !Object.hasOwn(CLIPS, id)) return null
  const { image, video } = CLIPS[id]
  if (![image, video].every(value => /^[0-9a-f]{64}$/.test(value))) return null
  return id + '.' + video.slice(0, 16) + '.mp4'
}
