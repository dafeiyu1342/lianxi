// 仅登记逐段对照原画、确认身份与动作的静音成片。未审核的文件不提供播放地址。
// 键为原画编号，image、video、poster 分别是原画、短片和首帧海报的完整 SHA-256。
export const CLIPS = Object.freeze({
  '01': Object.freeze({
    poster: '1825e35f6a1a1691d45f4c51dedf0a68bd97958e02c65d1912f945afe266b164',
    width: 720, height: 1280,
    image: 'e0e4d7cfda8c5c6f62f675a7c56a73e5d3595b8c0a6e43296a904538f440dd10',
    video: '53de2304d6e5cbe42588ac107221d09d406c78933756446ca45e21760d915021',
  }),
  '02': Object.freeze({
    poster: '1ab79a97f6003741bda4b2e9d5a08903cb7fe151bd4f4f91c7a24525e04efc9e',
    width: 720, height: 1280,
    image: '95395f9aa957ad5360f7091554d1d060095a7557663b5baeb43f318cc2d408fb',
    video: '17222525f431927c2f41a905ad1d98d6fb3eb05fac9eebf60e957919f3811e28',
  }),
  '03': Object.freeze({
    poster: '141ea139d05094c9550088822ef8368c06f5a63a1774e1d8e71553cdd00cc642',
    width: 768, height: 1152,
    image: '2f1ad3e3a7ce8636390d69125a59b34304fb46337a35941e68931b9107d2da38',
    video: 'e2ea7a88430c91214d5cc84366dcbe73ecc14421c6a2c7bdd50fa7dba3bd6fab',
  }),
  '05': Object.freeze({
    poster: 'e19a32a35a820ec3945a0b10194651b3c1528d2df7b77a6fc78b62675eb953cc',
    width: 720, height: 1280,
    image: '947a4eed1845b339b19eb5e85e2c899aaac28cbe57aeaf1ff77565a9ff4670f1',
    video: '7f246406a2933e70453b405f23b3aed3f03e2aedc9eb0bde5cb5358ad942388d',
  }),
  '06': Object.freeze({
    poster: '075336a91a809cb4c0cbb6662313ffc130939042c22c5e8cf7d9dfcf86fb4652',
    width: 720, height: 1280,
    image: '4a8b6a751bd0d923ac5304b94e9e4795f2905f8cbacd715ea290c33926839ca1',
    video: '211b3ae4c443ada0726cff0755d53cb519f33a3aa21d63788374188891a1c61d',
  }),
  '07': Object.freeze({
    poster: 'cc7c909ed2bb2aa4bed3f532d9df0b50a9e799418adde6748592e863bfbb7c99',
    width: 720, height: 1280,
    image: 'db8534a575620a9899b91f09784d4cae0ad7315069ab0d256720fbf0437662b4',
    video: 'b18ed5ff3df5b44a4254f2731a841daf4f99274ee236a7afe8b96aa162f0ac36',
  }),
  '08': Object.freeze({
    poster: '859a5667db089b9f7288e8c1ec435ec142f63eea278c11c8d226d0d3fc85febb',
    width: 720, height: 1280,
    image: '85bb26cfc7958cf55257708da7355e18d81723f1a26928fda4100ba60c9a2abb',
    video: 'e7c60fcb3ef4bdb90b8995ea143ad008ba6519b37fa137abf1a8400af812d936',
  }),
  '09': Object.freeze({
    poster: 'b290d8b3572c136441e91bd12c519714e6f79591fa4ba06df20ef28651af5503',
    width: 720, height: 1280,
    image: '6088c3f66505136056a8fc7fd8121e2e751180e4d1e155add21f609f89efca46',
    video: 'b58af3f018bb641238a9091bf8faaf17ffc48038d229bebf586ffcd39819f26a',
  }),
  '10': Object.freeze({
    poster: 'a3fd471bbec1f7a55fe1eabe74652a08a739a2f977c2922eef8efe486b6304cb',
    width: 864, height: 720,
    image: 'e5e333a5926ec8647d99df91c2dbc516dca833bb1528d55db6e33016da8ef5d2',
    video: '52a927b0cf7c9950cb334c9108bcbad4c73b1f253f468bb04c1c6db2e2c331b6',
  }),
  '11': Object.freeze({
    poster: '0574c02ec20bef55799aec015747b29ff3fdfc90937159b7b920e7be01a59542',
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
