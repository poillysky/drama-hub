/**
 * 红果 App 播放请求签名（X-Khronos / X-Helios / X-Medusa）。
 *
 * 2026-12 起旧版 x-argus/x-ladon 请求被上游返回空包，现按新版 App 协议签名；
 * 算法与常量对齐 hongguo-rex 与 MyDouyin(hgsign) 的公开实现。
 */

const encode64 = (input) => Buffer.from(input).toString("base64");
const decode64 = (input) => new Uint8Array(Buffer.from(String(input || ""), "base64"));

// rex/src/runtime/protocol/signing-data.js
  var SV2 = [2813263392, 1900671446, 1206176263, 3920990055, 2478384350, 3323252981, 951050479, 2998644083, 3796124867, 2637884571, 3749394404, 3635506496, 4172034488, 1991878923, 836252654, 2503986788, 892704164, 1175044411, 915558408, 2355956005, 1576386935, 486274347, 2320476144, 290235230, 2173958532, 2054850355, 829076693, 1008783305, 2799191123, 974671884, 2039399546, 2544331560, 1724186518, 1366385731, 231930939, 3043585447, 3152755397, 1548997124, 3542485198, 1920580076, 4095250127, 4158100443, 858571921, 2876681749, 2615928615, 413143940, 1542060199, 1603315540, 968254400, 912735363, 2090005780, 2642253015, 3806910890, 1602133673, 2059224401, 1453196762, 1084380722, 1039509925, 3132325248, 1161987804, 1063079544, 64468829, 2986232567, 2779457187];

  // rex/src/runtime/protocol/signing-hash.js
  var concat = (...xs) => {
    const a = new Uint8Array(xs.reduce((n, x) => n + x.length, 0));
    let p = 0;
    for (const x of xs) {
      a.set(x, p);
      p += x.length;
    }
    return a;
  };
  var utf8 = (x) => new TextEncoder().encode(String(x));
  var hexBytes = (x) => Uint8Array.from(x.match(/../g) || [], (v) => parseInt(v, 16));
  var u323 = (n, le = true) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n >>> 0, le);
    return b;
  };
  var u64 = (n, le = true) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(n)), le);
    return b;
  };
  var read32 = (a, p = 0, le = true) => new DataView(a.buffer, a.byteOffset, a.byteLength).getUint32(p, le);
  var read64 = (a, p = 0, le = true) => new DataView(a.buffer, a.byteOffset, a.byteLength).getBigUint64(p, le);
  var rol = (a, n) => (a << (n & 31) | a >>> 32 - (n & 31)) >>> 0;
  var ror = (a, n) => rol(a, 32 - (n & 31));
  var ror64 = (a, n) => {
    n = BigInt(Number(n) & 63);
    return BigInt.asUintN(64, a >> n | a << 64n - n);
  };
  function getIv(iv, data) {
    for (let i = 0; i < data.length; i++)
      iv = (i & 1 ? ~(iv >>> 7 ^ iv ^ (data[i] | iv << 12)) : iv >>> 4 ^ iv ^ iv << 6 ^ data[i]) >>> 0;
    return iv;
  }

  // rex/src/hongguo-local/player-hash-data.js
  var family0Configs = [
    {
      base: 3997655695,
      rounds: 100,
      source: { a: 0, b: 1, c: 3, d: 7, e: 4, f: 5, g: 2, h: 6 },
      destination: { a: 7, e: 0 }
    },
    {
      base: 4272070413,
      rounds: 96,
      source: { a: 5, b: 3, c: 6, d: 4, e: 0, f: 2, g: 7, h: 1 },
      destination: { a: 2, e: 5 }
    },
    {
      base: 3565944766,
      rounds: 94,
      source: { a: 7, b: 6, c: 5, d: 4, e: 3, f: 1, g: 0, h: 2 },
      destination: { a: 3, e: 5 }
    },
    {
      base: 3294847055,
      rounds: 97,
      source: { a: 6, b: 7, c: 4, d: 0, e: 2, f: 5, g: 1, h: 3 },
      destination: { a: 4, e: 1 }
    },
    {
      base: 2638911426,
      rounds: 96,
      source: { a: 3, b: 5, c: 2, d: 7, e: 1, f: 0, g: 4, h: 6 },
      destination: { a: 7, e: 0 }
    },
    {
      base: 3879464831,
      rounds: 99,
      source: { a: 6, b: 2, c: 7, d: 4, e: 1, f: 3, g: 0, h: 5 },
      destination: { a: 6, e: 5 }
    }
  ];
  var family2Configs = [
    {
      baseLow5: 27,
      orders: [
        8,
        1,
        12,
        11,
        9,
        6,
        0,
        4,
        13,
        7,
        3,
        2,
        10,
        5,
        14,
        15,
        8,
        3,
        6,
        14,
        11,
        9,
        15,
        5,
        0,
        1,
        10,
        13,
        7,
        4,
        2,
        12,
        13,
        3,
        11,
        1,
        14,
        11,
        4,
        12,
        6,
        8,
        5,
        7,
        2,
        9,
        15,
        10,
        13,
        7,
        15,
        3,
        12,
        0,
        6,
        5,
        5,
        1,
        4,
        11,
        2,
        14,
        9,
        10
      ]
    },
    {
      baseLow5: 2,
      orders: [
        9,
        8,
        13,
        6,
        10,
        7,
        14,
        11,
        0,
        1,
        2,
        15,
        12,
        4,
        5,
        3,
        9,
        2,
        7,
        5,
        6,
        10,
        3,
        4,
        14,
        8,
        12,
        0,
        1,
        11,
        15,
        13,
        0,
        2,
        6,
        8,
        5,
        6,
        11,
        13,
        7,
        9,
        4,
        1,
        15,
        10,
        3,
        12,
        0,
        1,
        3,
        2,
        13,
        14,
        7,
        4,
        4,
        8,
        11,
        6,
        15,
        5,
        10,
        12
      ]
    },
    {
      baseLow5: 15,
      orders: [
        10,
        11,
        7,
        14,
        9,
        12,
        2,
        13,
        3,
        6,
        15,
        5,
        0,
        8,
        1,
        4,
        10,
        15,
        12,
        1,
        14,
        9,
        4,
        8,
        2,
        11,
        0,
        3,
        6,
        13,
        5,
        7,
        3,
        15,
        14,
        11,
        1,
        14,
        13,
        7,
        12,
        10,
        8,
        6,
        5,
        9,
        4,
        0,
        3,
        6,
        4,
        15,
        7,
        2,
        12,
        8,
        8,
        11,
        13,
        14,
        5,
        1,
        9,
        0
      ]
    },
    {
      baseLow5: 18,
      orders: [
        7,
        5,
        11,
        12,
        6,
        1,
        15,
        14,
        13,
        8,
        4,
        3,
        9,
        0,
        10,
        2,
        7,
        4,
        1,
        10,
        12,
        6,
        2,
        0,
        15,
        5,
        9,
        13,
        8,
        14,
        3,
        11,
        13,
        4,
        12,
        5,
        10,
        12,
        14,
        11,
        1,
        7,
        0,
        8,
        3,
        6,
        2,
        9,
        13,
        8,
        2,
        4,
        11,
        15,
        1,
        0,
        0,
        5,
        14,
        12,
        3,
        10,
        6,
        9
      ]
    },
    {
      baseLow5: 17,
      orders: [
        5,
        8,
        3,
        6,
        4,
        2,
        0,
        12,
        10,
        7,
        15,
        9,
        13,
        11,
        1,
        14,
        5,
        15,
        2,
        1,
        6,
        4,
        14,
        11,
        0,
        8,
        13,
        10,
        7,
        12,
        9,
        3,
        10,
        15,
        6,
        8,
        1,
        6,
        12,
        3,
        2,
        5,
        11,
        7,
        9,
        4,
        14,
        13,
        10,
        7,
        14,
        15,
        3,
        0,
        2,
        11,
        11,
        8,
        12,
        6,
        9,
        1,
        4,
        13
      ]
    }
  ];
  var family1Configs = [
    { baseLow6: 17, order: [6, 4, 2, 7, 3, 0, 5, 1] },
    { baseLow6: 51, order: [4, 1, 3, 2, 6, 7, 0, 5] },
    { baseLow6: 54, order: [4, 3, 7, 2, 6, 0, 5, 1] },
    { baseLow6: 39, order: [0, 2, 6, 5, 4, 7, 1, 3] },
    { baseLow6: 37, order: [4, 7, 3, 5, 1, 6, 0, 2] }
  ];
  var family1TableBase64 = [
    // Selector 1.
    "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",
    // Selector 4.
    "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",
    // Selector 7.
    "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",
    // Selector 10.
    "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",
    // Selector 13.
    "dfsBuHvZCyaf3Ys7pHTrjouf6910O46k64uOnzvdpHSXQJrn1elp2pqXaUDp59rVaZral+dA1enaadWaQJfp52dK4TRaRRQR4WcUSkU0EVp9ofiA7p8z3/h9M6GfgN/uc8RZ8dkcsAhZc7DEHPEI2bBZCHPxxNkcCLDZWcRzHPGLszhXFdqbXV+f0fbuRgdo0V8Hn0b2aO6HDoYsMsYfn3itnZqKjS0Jk/4Bn0uFlvJb1oLvZPjmAYJb5tb47wFkbNumkIETFuIo8y0Gt+R1wS0odfPkBsG3dS3BKAbzt+SSQmy+2F1wU2yScEJdvlPYcGxTkr5C2F1TcNhsQpJdvl92SnyUfEB4Sl9Adnx8eJRASnhffHaUfHhAlEp2X3x8KDV9/aQll/19KJc1Jf39pJd9/Sj9NaQl/ZekfTUoJf3RbEyjldqjmTRF4yai/OXj4zTlRfwm46Ll4+M0JkWi/LbaUHTL+PWkULb12vh0pMtiLVmeie9v3Vliby3vnt2JfStQtakIGzhQfRsrCLU4qQBoaACuAKG9aAChaAAAva4SceOfTVnjeqludw0Z5zASd6kwbucNEhmu/v3G0Dd7iD5Srae2o5+ArT6fUqOngLafrYA+p1K2o4Cftq1SPqOnAcmuphgZJ1yuASfJGaZcGCeuXAGmyRgZXCcYrskBGaZAip9gzDHZ60arnyGuQUWNn0ZFq0Ehja5Fn41GIauuQXREXsAodQufXnQLRHXAnyjStdnfX2WGNNnShrVl3zRfmgipNd6NPTypmj0IjTU83j2pPJo1CN6NYv323AMF00Em1jPAzSCe6M7QQtUlE6nrBrtpTzsHXvxpBl67B0/8O9O8oQ2MK9c4cpLxahjN9az8/t5F9Rg+6d78Pv4YRen1WQsEWDHvWxGOxjvH3oH6dzuO+saBx3fe+jt3jsfG3oHtrekwogUQW+ntEK0FMFuiEOlb7TCtogVbEKLpre0FMF7+EebVB3TWEV50/gfm1tV0EdZe5v7VB9Z01RH+XgfmRyvPE9dFpsvPR6YrRRPL16bPy0cTK9dFy6bXzytHRRMUc4kPHJwaC4kUGnOcDwscGokLFA9zHJwLGhyJcxScDx4ezWXHiPfVzR73Hohl1cf3zdUeZR7HiNX3x80eHohllATj+6ZRgi/jlIIEUfsvpoLjL5T7BKZRianj8M9D9zS50JI8Tm3NRpK5zdBtPEZOzZJGuTzQTm1GzU6S0LltPJBEK0S/C0C5K5BARAtEub9AK7mQRES/C7lAvytEkAtEGl1v0/9KlVFvGpVdStNR/5VvURrTXf9KUZX/b10aStOpmEjozygdfUipHZgo6H3PHUh9qeiYzyh9Hc9ImKko6H1mOxhCiUxsO31MZokYbEJMO2x9GGZCiWxMQjtmfYkYX0wNMdMiCs0NXwpMIjHN0woNzV8xTNMizQrTDUxfIjEtNdE5Beg2/+T8DzAADwDhD+QA/A8w4QAAD+HkMPwAD4I4vmUlH3FxvoJxOB9lcSU9s0BRRzLoEkA96LMyURJHUR0qc0sYGw4qURsdGHMOSxsqDlFzHUsYDhtLKh1RGHPXHfAknMX2MfDYF/n12DGTF/Ax2Nj5k/UxF5Pw+dj12APo2YOzyBMJ2QMT6MiDCbMT2QkDg+izyAkTs9noA8iDn289Ps0qSzo9n0tvKj46za/BNa8+YM3LNa/NwWCvyz4n9F3vczb5Gl0n+fQ27xpz+V0aJ+/0czYa+XNd9Cc27/eKMtvlJJg3MveYiiTbN+WYMjf324rlJDeY5TKK9yTba0aUu/UvUhKUa1JGL7sS9VKUEmu7RvUvElL1lEZrL7tOYCWhP1gObiVODmBYoW4/DiVuTqFgP1huDj8lYE5YobHemVlQBlXtmbFV3gZZ7VBVme2xWd5QBu1VUJnesQZZxbesUd5H/lCsxf63R1FQ3v6sUMVRt95HUP7erLfFR1E/KWEdB1tHc2E/RylbHXMHR2FzPx0pB1tzRwdhKT9bHY8GtLnsyyR0tI8kBsu5dOwktHSPuQbsy3Qk7LQGj8u5CSGFkSeO5xqFCechjpEaJ+eFGgmRISeOGucnhSEJjpEWaqgPtm2/bKgWv2ptD2y2v6hsFg9qtm1sv7aoahZtD5L74GWS+grc4JIK+/pl3JIK4NySZfuS+twKkuD7kvpl7IFCiaNTm3xC7JuBU4l8o/6e7uZpXTE2hJM+8utZngUqqgmzIH3Ytwkq2Kp9s7cg2Am3KrOqIH232CAJqip9swbwSypEX1NMbINy+dG7Wi7E0/LvrfZEZ4kdT/VpMuyW1ZRY+Ey8zY5Y1c2UvPiOTBHK6y5qbpC2zJ930OsnUUuIipXFWgVjHZWIY4oFxR1aY5UdiMWKWgUdY1qViogFxV5HgLui0FVXgF5VR9C7V6JVgFdeu0ei0FdVooBHXtC77yvEoc0HuJXE77grB6GVzbjEle+hK80HlbjNxCvvB6Fl23hZlDZ7y8AeotAQxhYfosAWHsbQHxAWoh/A0B4QxhnJd60bCfuEUYYmQjIJ8PASC7WSGKOXJuxhJ8+/Yy7Btr+7mzwV9hBiqv4PzMLUT6k8b+1g3xiZsFFlD35yGb+RVQaflVM87Q23o4jYpEnhAIWRE+1p4V3AZe77GwrifKS6dv1t8Xeu4FYsbHMSypWPaBLyW42V9j7j5npHZ3kzRGKrrBIbnI5+rfW4gTvnUvLhoVtTVtWPplNALO6fGrylW3f87F7cIekmpVtfdPzcy14wqdsPwN0/167WvEwDSrpMP9dOq9YETk/TvgTSPK/bcSRd/FzvpgeqTk/T1L48oonQCj+jUCoE/HbH75sJ/SqiiDhTCqfRiEfIzpqDJeae44hHgM3OIuaARZgjzorP/5z57gvFB3QnzuaAzUKYizc6QPv6jLZ3Mf74PHQwZJHQ3uxanMW5qiq0lJ/0D/hcfw8gE9wyt8ZsbEnAa+3UVLJHc4/+Ovg0wzcP2LIWfCclrwtGmW8xuJi/Ja9rCUYxnLAQZ9s2hQzyncJmk4QT6pLs8p2Cw2YT7oKbkhRi88U3CL5tQambJxXC7oJjm5L048OjVPoCsuP74uPDA6JUsuQDwvuyU+Kj6e8n7UO5rClBKenvvyTtqy257Eep6esns6PkA1LC++KvIS257OtH6eUvH6cpGjcRKRLlLx8fpzHUHs2MZmMaracjXYayrdfG9+xOzBJ7a3nGrye11YaiWzcZFx2nKS/ifH/rFmvJ8kyoxUmF6ttYQQDodUUDCEUDRdjA6VuBqk04h5FIdbtryL7ZQ3T17zeGyhrXk4gb/2wFCO0FQEMDcG+QyLhLhXE7PQW0bfX5lBryGT0F/LRtlR39BPSRaj21MOXCcA04Sc4OyDDlOsFwTcg44QpIdjXFlbId/WwF9DlNxsg4ceUKMA0qajRa/QxxWXUNKvpsNAqOyV4HUvwEYwP+RPGiWyCq+6b5ypY2rC2pW/ikI/ICRgppdP00KloNKjOkka7N/v6s4fFO1exBaCiYDhLrt+cebuzh0URIrfGZSF13hhaqLnji30kz8No9BvFEN7GeAW5B8G7sSeXRrDnw4jfYTXvaaK5nlZOMV8MoSq/35vfxx1y5xpnmDW1gDtS/czTeOfY29g7U37lzPHnfishaIMCKx/BJ5/f3Lqo8vvPecdQ3DoDZEk1vh2gtbS+A2YIQTW8tgNhqb02HETC3ro7wovM/9zowt6arjvA+oLP28o8wr2kVLYBI32qH968+oIuw9jKaWL5+PjJdKTkqmlg2vX5eLjJdPlp5nrh8WOBIpNCY46PgfFjQ4Eic4NRYoJhLfOBYuS4yfV4+mpjj4NRIXKB4LKs+bva490DwQCyrvj9u9ka8r/bwaC472n8xHacUJIgeuqdJTB2Hf40SfKEkGN838zhGvG+u9ignMI0SHH+h3OMxcpLMbYZuzm3jMWp2koRqazbKhZbkcSDK/V2BBCJaglwgygX6XSFdAMqFJFoh+oF2amuWNMrlIvpdAFrJhSSajvp/06jsUtJQmo6q/H/rV6qM0uh6m/5B73tGSu3ARExFQe/reEbCRunoS8VEQn/u+leqfIvSmMd8RulA6ktFxGAT2uljMkvrS8RgYxLaMUpkYusz28EQiWmebvhSYBL6EolpVphuYBZRaP5iaoiZMBNKZNph68NhmhZRaGj+ingACCfnf4AB4Qd4AHgIJ4dAt/lvqYnOKSiLK/EVjMP5iZI4AupBn5X5iIsTxPEtK4AJB3ggB+B/kkGX6JkFijqYc1hSidrowIjCmHPYWFLpwthwiOpQmVvHjpmEx77Ir8eux465mITPLLaPue6AJ+HrWMLYUHGIms6frL+Aj8HGHkyYzR6YQEcfQB5MmJjNRkWeSBhAzx6c8dFp7vlcelN7XfapeW0OBlZZ0vl86/FpRJ9FnshOGBgBa15+Da559XnXmOs6yae3P7F518if66Kzydc4oe96n9m+KZe5x1QkvCfZvsEsl1Enwby5V5TZLqefs8nv0jh5ViwnwZS5ud/ZlainXJMyelp72ZWQqqc0f5GSWDOi3K0KdfspcXIAw3PCCnVz+CkBwXJwcwIrCf01qn+RopRY2wX7wXIocXMKyGqHyoyt8jaONchqr4LK9DKoao/1zsyCioLyZi32vz0tPoqC8vdmvT7yhyq+ZY3y8oYyqMpsj8269T7yZ4UqjuqYOwj7OUrZ+dnqmDs6CEvYOpr7SQnrOM6lY6d9JDFYeFzOpSNhpzVfJqF7NKDNZUg52DoKm/vpNWBfJqGle8yM1DgpTDgPcUlwjNQ4PykMcTzXSAgpjDx7YLNFtfhVa7Noe2D7tUVVbftls1BDfbAMOXE8L9RIiFCzbftFZbN4L+OWBJdU2NeX1C/jVpAE39RX4JbcBy+TSuQbFWLfDJzP8iwgnPSRX53a5GMPFEoc25fUVwDnlizrirHx93Q3T5u9BUlQwVbtVembvcUGSVDpw75VUU2YBd7VcmEblMuPk2G3TOx4qk/6mmIygF9SIVUF6cNOuFWZtSc6I56Wf2/Fd2TCqm6m5D+JWmL+vINe4m12rKbEwmco7tCqRBxTLEQsKO4Y06pUKhjrQFSsLNZzg7SNUF53UVbUKhir7EAs3r0SBfSqOoLygt69qhIFPIWuuvI6AtwVCK1sJn7HXTl5PwitxG0mXj7ArXxfIQ5tPRKFrgK88tpdaT7AJa58DzC2+AD2EIWG9oAwthD9AIa02Vsu28bLokmAh48yNBGSHXMJZg87ef5I2CfMSL5r3Yb+gBAFtvAwGL00kViolcQWpn4SU/V/YJPL+IWNKnvwqbCHsP3d3eQmTQpvuB1FxFAQ5wMuc9/fnOJpj6wy+Kz7xshM5XlrB08L7wIojJxok1CuBLdiYZs6y5vxGTfXO4u/cyXVtetv3DmX8mutxw3/1OA1nQJicdjgdCQSW2WVaqy0f0STkN+yqn6UDw/dmqLj5043Kd36ZRpQ+rl2teb34g4p3brjZ5DmeXV6mvYlpvblOVB1eppatSbQZfq5dn4A7l72gknd53o33Y4j6eLfTOgn4Lc7fhwsMUc8QnbWGYVSEU2EVvhxVnw2ByzCHBbCXDxxNgdsbHYW8RxHPAJSOI1WEUXEmSg+oPvnzHdfgyGLjPHH56F/wOdSoaX8pGe0vbvRAdrXa6emYmNLAl614DsZvnnAlpa5Nf57AJngLM5VhfZm1+LXwaeRPZp79EswisH8LXldJJxQl+8UNpt8i8EteV0wyhCbL3YX3JSk25SkrxB2FxwcNpuQZJfvFLYpZOCEhTjbSt08uUHwbQsQpZLdFx8fHsplTUl/P2kfF5AdHx8epdJNXz9pyWU/Sl8/Sn8NacllJWlfDUpJf/+dEh8lHxDelxLeF58dJR+Q+DiNSZEof/ltvTY+HekylNG4iSh/+ThNNhTdMn49qa1Llmfi+1u3WNhby7tnd2KWG9NopfZoZjRNeRG/ybjoOEAoGgBArysa211DxjmMRKrfxgpCLU4qVNz4Z1PWuJ5EKozbeYNExl1/vzH0zR6iqwpUbSrCBk7fGhqAK0BoLwCnbauUz+gp4MBJcoYpF4Zrz6fU6CmgbauyqylGxglXQCtXgGkyRsaJCYZrckCGKddU66nt6Cegjyugz6mU7ehnZ6NRyKprUNHdAlEd8CeKF+pniGtQUaPRkRcwSt3CJx1t9vdXmSGNdLRhbdk3zVe24icYc0z2OpBR0WpQSKPrp78990DBdJBYtFB1yUTqujNmD0JjDY93qvUMcDOIJ7qJbtrTzoEXv8GB1+7BE/9OmkJqjXdjD48mKo9mDYJ3Y0+/jz9GUXq9N/HOsXeg/p2jZLwaRnM9q5wCAVbM+1ZE1qO+ceDxnfeOzp3jsbF3oP5vaAPjyjXONL93UT2GTzq/hGh6a3sBzBYXnf+BuXV1hDtEawHMlmh6f4R59QGdtZeEtZe5f/UBXV11hL/Xgbk1azqMaAHEVnv6VjtMq2gBROn188pR0cSyhcYc58MCRyKR6UrRxPL181ziAwenxgLF4gLFwxwHp0YGR+IcBefDgsrzxHWR6fLR8/LRxMp1ken9cbOHB2JZ9aUgQdT+i+k4x70HYln1cbPB+L5plOALJfgL5T6BaZTg6jj889A9TWJHc9kx4n21h3O1R5nHMeJ9s5MkdG4bj1EkENECUe7vCm4zdBuPkZNk0QrR7wJQLiRKLiQR0e8C0NDvChHkAlEutCSPU1uzUS6kUS4PtFNbs+X/W5eG0nRUagcmCnrfM1JGZZfSdNT/myYS+jNKR18qUl8qOuYzSgfHMxJmKgp6X9fb9L9SZZRGW5TGdNe/UuWT0I5ZXyIGG5cCk0hM83TDH5NZIgab0E5TQ8y0iELzF0PzVwzTtIhCwnQD05dITLPZDoZQIhNbnw5bH4aZUCLTQzg5DD/AA8BgHM5HWVyJr/8DDMADQDg5jm9ZyUdcnCAsUNSRDLpEzw/6rEyUxBFQTXROAbrNf0s5AP8DTDjAA8aSSkcUxpzD9kV+PXbMJDzURgfGnMOSSgc8CWexfcx1fAw2dv5k/QXFJHw+dj12zIfK3BLGhkNUikPUXMcSxobEbDb6APJgwufSm4qPTnPPwAQ68mDCbPZbj0+zypLO53DNqw9Y8/Jra3Mw2OuyT8169uAs8kTCAHbCwCD6LPJE/lwX/YnNu0Y9piLJ9k25zEk+vc27xlzXosx2OQnmzb3Mzf22YjkJpma5jOI9yfYNfdf7nE2+xgmXxsk7/ZxNflQ9pdHay66EkwMYVqjbT4malNHLrkQ95VhJ6A+Wg5sTiZtTKNgPlkPDTwmYE1aomxHlbv2LlMSapcTarlH9ixQVVKZ3rEFWe7H/7VEUlDdrbJW3QVY7VGYta5T3kT9U8StUcdSt95E/vzfrbfFRFJR3ZhaUQVV7rGZ7bJY3lEFV0UFYys9Wx9wjicFyLh077c9RylbH3EHYAW0u+zIJ3aMt3WOuAfsyCQk7rcHjci4dSljHwdbR3E/Y3E9HysHWUflJYUiCY6TGxa9a2wObLarCeYhjpMZJYRrqg23bL5uFKpvFg5pt2y+vLaqaRdsD20hh5InjuUZCoUZCZMiJ43mCJPi+pH4Zt/tm4FQi36gQpMK+fhm3JLigUOLo1CYfe6e7eVpXjI2/pI/8epZnAeE+eJmkvgK35Di3ZNm+pL4CNkiCqkrf7C2gXH70rpYL2wq2at/sLUiC/JIK0dcUkwG0/HurPdEZ8cdTfZoMu2ViasIsSB/2rYrCrcqsKkgfducd9PpJ1BLz4phiQXGHViV1MyUvviMTVmJlsVbBWAeiZQdisaJWwViYVqUiYkFxxyUWPhNvs2M18rqLmhukbYSVKOCRF/TuVTvuykFoZTPxV9UR9O6VKKAKcWjzAW7l+3Hle+hK8wEubjPxyvtBaCUR4K4odNWV1+CV1+6RKHQV6AcwtAeEsYWhiZBMAjx8lIcoNISxxQew8l3rRsI+YUZCrSTG6KWJxNjJ8++YSzB7Nl4Wpc3ectmwhYcx9AeEKFTZg59cxi9s7SgiNmlSeMOq/wOzMPWTmJXBZ+UUT3tkYeREe1p4F0CZ+/6GgjgfcO/uJk+FPYTtz1s72DdGZiq4ud7RWd6Mz2s9buDOuZRfFQvbnIRyJbjYKqvEBqcjkXjo1pRV9aN8FBCL+6cGr+muXX9b/J0rqZqE/FZjpf0jtas1L9OA0s/TtC+BNM+r00np1hcdP3e608+106o1gS4cSRc/17vpdqrT0zS1L8+B1h0/uxd3SOkXTOr2A3D3shGys+ZgiTniYBHmiLPiszm/3fH7ZkI/ATjiEWCzs4jnZ777QvEB3T+zOWCzEObiiSK0ws8olIpoKCLOlMJptIot5Sf9Az6XClsS8Fo7NRUbPz4PHQxZZIwDyAS3zK3x39Hco78OPo3szQO2rAXfyfAO0L4+o+3djTe7Fmdxriq0p7DZJOGEunzgpiSF2Hyxu2/J61qCUQzmu3yn4LDZhCSCb1tQ6ubJDbC74NimJH2F64JR5lsMbsksxNm2TSEDJ/tJ+1Aua0r6LvtRavr6SUv4+PCAKJXsvkr6+y9J+2pQKPmAlPC++OxISy77+lH6a/Aolb6A7Pj4gPC+7JT4KPlIl6Fs67Xx6etJbbWh6JbxRPnLx8dpTIq7E7PE3lrePcZFx2nKi/hN37rFWrI8E9/Lx2mKxk1E+Uczo9mYRiu1YSRS3e4aMs7G9STixj+bsnpd0QBC0QAA9hBd/fuNoW9CewHQ0ABcASQy7lJh3M4bcVKh+jZWEGo2cPpWoGpTEbkwXANOkjNMTrgCkl1NMTJGTwE/bVulfDJMuU4wXJMDbEc/WwF9TqUxMk5cuQJMkwFtW30+pUZPPwF9pFpPbUc/UbzoFojqgBY+6Yi8gFHqXYOKPhuNQlZpvrKlDWvLvhpdP42KVoNCDGmka7O/v8qKGo1WP0Ncg7LXgRQ/wZhjUtedoYWqSyY80U2sZ4CbQaaDxPrtuQcK+HfSDLx2D568G3tSeTRrELz4DXbTnnYOeLxTNXsQGmt7eDQRUmu8G/XvHI13jr0DtyKyFgiwYt7S6735ffwxir0D9XfuHI+NfNL5/b2L6jHvvHcc9Y0Dj+tZ5STj1TCarnGmeUMbGFetqyO86PwPzOisvfwjzKsPC2C2IETTW9sOzK3pqiP8vUULINK32mFaqw/oIqy9zP22RNPbIVoLYCC22lvTYUQLFjgSKTTmOB81FijmEh84OIomlk2vn1eOOB8WNDgS5yiui0yfl48mVjg4NRIXKB7mlq+fj0xXiiZMl49Wnieui19MxykFCaL2BF8oCcb3TaMQy6rvj5s9PO5pElPH4Z+HjhHvm6s9yjxMowTHXyj3CaqPmz3uPRDL76s9PJrLjhFyf1cggYgWiIByIYlWiH4X23iMmp0koXMXiHKBfleIIJ3amiWNcnmgfheAVnIhiYiMnCRzm6HbeJqNcqEleZza+56RUjswUdA6+lIxkdCfUZSmoyr/37o0UdD7Op6RMFP+lSrfojSmu59ROpD6UtExo/7fNCq7lKYqozS63qb/lZqnG74UmERiFJq/mBpipkUSMdiYhHbM+kRimhWmG5i+hBKZdtj6MMymRRQamr9imNiEdvqYzBIxmdj6zHYwhBLiSnwF43A+yuLiBHF8y0o+AR4AHsLJYfgkjoB60GdlosIBHsgB+B9g0CV6ZoGijmQAwsn5H2AAHm3+W2qicwrQYybhsS/y67HtY6474Ek4izDmHDaWVDqi67FjLibh87GWMDZUHKLmOifrL+BjsLHzHJZUojY6MOY2HKI6VOaWMHSaez6X3lR8lnQ+33p8mlWQBxMmZrPRB5d9al6bg8FeZ5EnshMGBtGal1+Da159wBNmswcm0JEHJxIG0LMHZ5FvymXuMRVJtjBv7hVltstJbN418ue66E9Jtm8wy2UU7+ds8rs0Tt7py0kwZW7utxU15rpO8ult3vI1Tui73uds3X5KnBzAsEIc3JzASkJ/sF52JaTqKY3WsELdHH5KwJzqX6QoJdZ2jX6wHErcnELBJeop16SMXnakJNaMKHfrX6C8WYv9b4+i/KGKb1mjvI8NstqroDK9Y4+ioPy9WW+LoQyqMttjs7y9j/xZoYqjbtqhMmOrvA2yqtpjvTOzoAzp2GkfSQyWc0noHg1oc9mXtjrmjg7CUn6Xc+lI2GkNHg62jsLmfjpS2JdJaOkecw3mDsJ+jlK2Oo7mflLCOg622GxRLX7V2h5+2SzUUB9s2xwjNc5PCkMS2h7Yfm1R1SxOHM8LNRIiQ2zbflHZLB7UNU4KE85DHCPPNRJCCiNPHPlGhdg3A6cSNvnYA4USR6f1y7gVJMH3JTwLCCd95NezJfUVwLkly/ZibPw93c3TurglwSUV9vXLFbgl98HLJPW1XNgG5fKjd6aYDOCXVIi++mZvsUESVFXYLRM7nurTZEH6sBNuVWZVic6Ip+XfW+1vQRJUsFX7ZrBvVVQTZkH6O7QqEccUC4rGOhAVK4u1CqKWmD/voNdPC4o7xrQqFREgbSOU113U3LUKxio7EIsVHZmwqpspefGbHaspsfCZeCubid9xVw5CcCvfV4hDmw+gd6+qRAGPvA9CK3GbiVfeRKGrAK+8do+aD3CJK99DV69EAb2qjqB3q668jgB3RaHg4aMMTYRkEvYJM5LvWjcSIIwtRD+AoT1cgtnDTp5/xz8gRIEtPIyhL00kFmolMUYtPoA9RKEhjPaWy7bxsihtk8IbbkcRsUl42iOrDD4rpzJ+YaPKHvzkxPmAy9z3NxQxMlN53trBvsK7AAojJ9rTqZ/EVP0fmIXsIWx/dzd5Ks6l/FrrcQN3OB2JxFZZJTbyZnzGzfWOzjV4TaeAWNw/K+0f0STktxqqH+XDQ7emrJQrwa1Y2OYk71xJde362+J5Xp2epn0JpK0JdJl+rp1WBpR+rl2teZl9eQ5UnZ6mqYC7l71gUrcf3k2340i6+Ln4udNNSre+6LhDSrfu+Nm9FZ/NAYswR5ydRTzHEY8Am0vMEY+QnTUHMBdPnM0Bm4VOo1VEEXGmFA/o/jnz3ReKE/oJ+O2O3zehVEQToRV+Rqmp2NiSgNfabo3/HkAmuGXwuVRoKT/pH/hOhm8esGUtc1Whvdm1OIvwaWSP5h79dcgiY/zxeehgbe9udID29Rnmi90FNyUpxM0mJNnlOwWHJ9TlO4XNJgkl6SuE3QXHNgoZOGEhzrZtN09uEHzbglKMYjB/S17XEmJwS14XjDLf109actmPUtPaV4NS0t9/SVlT0t9P2odyj9JfQ1py2dfER8kHhPdlp/fFZ0fJB6SEqWT3xceHB0Rkx8eHR6n0BUW3jF9PaqsN1vLu2Z2YJfavjU9HugxlW+WZ+P7WLdaSNFqpPZoZzcZexG8yLjpOU05jUiTKXz4+biLKXz5OUzT+2ZQ1ricRN28MfbOH6Orf15BxDiOR6nbjdt4gkXGXClWbirCB07cCBuAKENoLgIaKBgDQ64oGELGCUIuTCtW3aoqRccIVkOzhmhyQYcp1gpKcYcqF4RpwFWCajJFx4sp6ajv6Cegj1ehzKmU7+tkK2yrlM3oK+GkpNXoKaNvq8wWMUrfwSUfkWFv2TfOVLW1AVAf8ieJFt/39VWZII12bCcYck70OpPi0GhTS6PppVGgUsuoaVPTZGeIaVNRotPoD3AziiW5iPbV78MS/k2bgVF0ykbruDC32tHPgxW+wm1rj3djDo4mQo1mD4N3Yk8rPPVAwHSTWb4PQWMPjnarZgBXzvhWRtUDneGzsHai/c3PsHah/52i8bxx4fOe946jawLhyjTPNG11Uj+GTzu/v449RlF7vze+vhtFczyonGWFefUBn7eUfHeHvdWBuTVfnf2BuXR3hRe1l7l99QBdhDiNaALHV3prVDtMqWgCRvpre2l4AswUh0VoAsyWa3g74wMGpsUAxl5E4R8H5sKDBMcf5sMCRSKFA8TDHwamRuDxxXWS6fLTyfDSxcl1k+rz9vHJUNLFserpSNLF8/Xxkvm8aJfhCSTAO/zx0T5OYOkgQtf9iOk4pQrlPYBolOP5cdox4X+3h0e1R5nGMeN9c3OzhgVhWfX/vgVhWfdzscUL0uwCUC0m0u0IEuUCUC/REtECU+7sCCQtJRPS7ALSSyePU1myUCy2UywPt1NYsaSQJndvGY9TsDN3GY+QkmduE/ozS0ZeKiYyEmYqC3tfxgYmC3veMlNqXio75jNKB1Db9r1QZpdH1pTHd9a9U+Rb/1qWhNB1V+dmlNB31/6ZREDMtotD8xdTdwPQlEtOsMMAkEtM83fCl/BXDNC2i0NCDIZTIxNZnttaHYSaUyLTDtGPWl4jBxiRklojBJrTTx1tW8hEXJ4jjPisTJXEE1IOH81EWV+IrGBR1JIMu0TMLnVOAbvPfUhPA/wATDvBADk4Oww/wAPAQAAPwABBOzv9PwllsH3PdAQmfj12PHXMxkV+PHTMJj32DjZ0/WX8BHzK3hLHhENWhEDXXsYSxoeKk0hGFMeewsdGBMeewpBK149OssqTz+dYcDPa67FPz2vSm4qPT3PO58+oD1rz8Glw9OIs8kTCAnjAwiD6LPJGdm40+gDyYMDGBjjyYMJs9MLNdToJ5c68oLqN4T7J9g1mpSLJ9Uy5zj3O/rVhOgilz9T5nk69xQt9x8k4/Z5PfpddFf2LzrpE/T2/zrjHXdZIS+oPl4OYEVlMC5oQV6ubwAIYV6vZT4uTmFAr2g+VQ4rlb/yIlsWZEsbZrVP8iRSlPabT2sishVWX0sitRT7kmGuV95A9VfMvNelt8FAXl7397FAXlzVrsVRx1633kzwqZBWVQ1R7rnR6b5Q1lUJXZlekda5DVXgXlbZDVDpUZW5vLvkxC92hATmvwuJxLR8JisJxLx077SPeYa8C+TEJL1nGwdTT3kxL305FysHUUNhCW8rPVMXd0lLLVMXcQ9nP6YNv2y2ahhouqZtH2wPZrq9b2wGaLavFm8aBm2/aLyhh54niukRBSkRAZcuJ4XqhSGJLgGKlxfh7iGKlxUphwlDg6tcnHHigjv57lWUA46Rk4lcg3KsS+bp7WFWPj7+leJqmvwC25Dy1Zti+prwDOCb4vqV/GrSCwr1/GLQkuqaRC9DXFZAC/VJ8mw26Z2PGXH72r5cI2KP/eak90RjwtMAvSh32ropqrMqsK0oedcJKgqtI3e4sNrdo3ewuSoIJZrFUw1oGoWFWpiFhQ3DGmplhQ3KFViTiBWKyoVTBW2YXPxNvsWE2J7qLmBmkbobwHvX4StcT8eUzJi+/IhFXdHNp8gFv5vkJMvPJ+EFqJ27tyEFrZTPyO+R660nyAS1y4KwpddeV1BOW1eyQKXQV4CnjkBb17VSV1BL17JQroVde6kbBPmJF88vw75hLMHnYiJJMADx9laCuJMXppIrFQl0Vps7dcto3hYQz9ASEKbAEM7QFhbCH6Cg1hbPEB7CHwWTnF0x5ZZb6/oSDOB1zmiohNmhTecDs50Z4W3gVQGLvJU2EPYfu71g72jZGZyvP24CeX8QsbVf/ALEz9JKbqyiqxwelIJLbE4v6pwWs6BY8buHMu5ddaujVlVf0oHx7X3xZ/50qqayG/1Vhp/4gmrnd0ljfjM27CNiehXAluxXPttGpNoMv09DRN7ctzoOrtSyDN8+r0NNLFz/Vuuh1Hx8/uxR1SunWTuv0A3L3sBWrNyzSg9HPtuvVFx8+dblJ4BNjsLOI5jg7YLIS5eOJshDnirPhsDljvvlB8QPfPma3wMwqlIpoIiDOlcBqtIorsrDlYYo54hHf8vpnQT8BvMsEtc2v89wCALWvBdzJ88wS81k5NxcaW9+ivg08jezS0r89oe3ejA67FWZyrCu3N+Un/gM+lQkvPQwdDFhnjj98pOGw2IckuLji2KUlfIewpSSE2X+wuuNsWlLp5coPgYJT5FoNb8rpxtm1TyMAJC2w2STihLt8p8rqWYBSD+Vv+/kvSvhqUkpLLvn6U/hrSfpSavn7Skss+ICW8Lz47SkqlLyA7Pj48vC87JT5KPiDSPpTLmpL+fj48IEoluy8+xCyxt5Z3z+5usZYsz8T3t1JbbSi6Zfx60XGa8iJ+k3FxmqJxE1H+8sxoNqbRSu3RZSjbem18OtL+8vFxGpMiUURX/35j6Js9jLtUGLfzBok9ibjxz6ascV4ANDQAV4DQVKi+jRWEWpycvhWo2lSEDYlUt7uGjHMYVzSAUDQAgF5TrhMM1+SADIwTV64A02SMroBkV1OMjBPRz1ZAn1Mp29tWn0+p0VNAQB+p1lPb0U8M14CT5AxTLlPAT9tWKZ/Rr2xpw9qyb5oa6drs768yQ086Ii9glLqF10+jotWgkEZGo9XPENegonUgxU8w5pjsFC+6BaI64E+gos9Go5BV1500A6/dgyf+foPdtKedAy90E+sZ4GYQT8aeVB7NGgTv71TNHoTGGh4eTYTUGu/GHnVnaKHqkonUILF+e+6BgulA/Z07x2Nj7+8dR33jwOM7iKwFAqyY9610fn/vonoMn1Y5yXg1jOZ6nGne0AbGlWs7R+OdY+9A/Xpvfh9/jKL0c2u66gh/rwMDughrL3P/6msv/wjz6gM6Aoj0rXaYVtHR9HaI1gKYLa321nQY0QKI6ggvOv8Dc+uYLQjR9Nb2AocFDY7EOQrOTo3EBYqHOQ4FirnEBw5OjSLT5+WjiZXr6+cj05WiieXlo5Xniesi045ECo05zocFiWXT6+eVo6KaxNRx+OeheyjB8RfKfQLTF0qC8X3TKMHE++ZqjzKPY+Nmj3sPxLLqag+P5rJjxPvTcUpBgqj9F7Lq++NmDw/Eolyg3xUiyAUFoJVcSCKi31xIohWi3wWgtmZJo1weaKcnydxm6DYeI6NcaEkep7Zm3xVIIKIFotweo2YnSejcNvS+jmckzFQUlA6kvlR0zGe+VEwk9GeUjqXKtyiN6a5//zeNyi6l6agoja636X+lymek1A5MFPS+6ajK/7cuDaWYZoXpBqYvkRGFhuavGKZp5i+mhphpEYVEph22PgwzoaGdPiazRAw2tj6zHQyhRCbphi8FJpGY5gw2JqEds75EI6Ae9FmZKImJnlmgqCMZdDhBHN+yko+4gAdyAP4HmHBwcv4HGIAHgP+WmuicAnSbEl/BOJyPsrgHgIdwchh+gOyYi0n4fOx6+gv4GGzs/MmY6w54Es5i+4wNFYeouY4lJZWojQ6MOYeHqA6VuSWMDUl47Iv8euyYOYeNJZWOKIyfmtfmYLDXZeXX4JpXH7Dmnc+3Hp9mlSXkieyEgUH0WdnsgQl05MGEhAH07MFZ5Inmns+lNxUfncGEidls9AHk7RvMchnFe5ISTJmb+23Fcpt7RZntchLMm/wujZN3+jm5rpN8ept3jY0T+q73OZt8cpl7TEWS7Zt3jfy5LvoTm1A3h58SMCesLIcSN6dQsB83J7CS0B8sBxcpSom1XaP6eso1KaOXXYmJNSPK3foXKZ8SJwcwrFC3XQmpekqjtZcoKH9v1tvioyN/VqjiqFvvqOJb1ijvI3+Dqsz22CxvKKjM2Cpvg6x29ljvzCwog6pv1mL/26MoKKz2KqhM71iDXDoSdlqDx+VlElq6x1wD9rpHA9pc9mUSraOwuZ+OlIODsJ+jlK2OubmflLCOg62jdtpHEoPlXDqOuaODsJSfrQe2X1tUNYu2tl9UNosHNds2CzXUB9u2X8fzQo2EyJATk8KE8xDHSI2NhJDCyBPHc1tUi1+1tgc2SI3zk8KQBMcCwkkf+fUszxt/T3fztK4YPvZAocTRqU19BXBuybJ9SUlwSYV9/TJubsl98DJJfQVRIfbNwKlEvjJuBUnwfUn9y8SOp/o0GXYz4mn591Z7oiYD+CUVoq8pPuyEW5VZVZCQBBVs1b7ZW1sV1YRZkD7sF7ZBufzoXS3ZW2yQBFWVvuKOMa1KRcSCgrHKDsRiRa0ORMXKYq2CsdsI5XUXNTdIJqzqZkpefEfHakosfCbeZq1KxDHFguIOJebPO+j1k6jQStxm4pX3gwNc4sr30JXmyvcV4tDmA9zoKsArr90jUVFAr6oj6N0rK68jwF1R6Kpm4nfclYPQyt2rKlHAIy/oYPawk+ffMZcTiYVaSYzRS8KM5LvWjYR9CFFgCw9j6A8PYA9RaAhji+WybbwsSpu9+ChDEyGZBHhjC9EPYGgPCD7gMvf9DQVxLoDCyIn2tPD2yCqDz8opnsxUnrd2sG+MJzFV/wdmYeoI29/dTZ4Ke/CG21FEbNKkX9iosgc/uYxe0ykgFvdPDUf58NCtKavqRyKxVVaJDU77RzQJ+a3GSkpwKxa2OQnlV1Jdu/62+Dspv9Z63MCdcxmfcXO9o7O8ngNVp6dpal/T7TiSLn6udwJdpp9rp1Vr7mUvmNTtB+DudJPSrS86fpDSrTt+di/uV6enaV8CaZ6ln2tXa16mAcUTZ3PAZiHMun/OfPeF4gMRz3HEI8BmZ2gVUUScKYXTfgJ+u+P3zYQV0URohZ9RKGdzwCLMEWfFc8QjZGfNwRKT4ZsHbFkLvhrZo7lHfx18478HkAlumVtVaG92Lc7iXMgYf3weOhiyuxsdoH19RtsqNrYk4LV2ai4VWspP+gd8+gphd8GxTUmTGwTftqDUzQlJdvlOwWGzBk5YiLNtm0IYzN+S17UEo9yS1wWjzLcYYnfBTUkKsfl1+U5hs0nCCfTXkJZc9vWj8dlR8gEp4X3VoJT091+S9lHyAeF92Snx2X3x8eEBUSrx8eFRKn0B2ZOWXPaj1PT1lPT3k/ahXNYmvr91i7VkefGbjIuO05QXvHt2J2aJvbVWao9mRrMxjZgUifKXj4/TiPKXj9MUjZst49eT2mpD0ePTkS5D2dZrnTdIZNylwri4AoT2AqChAUPf7CG6+vcbpiJs4PStQNUBAPS6ogGEoiDU4qRC9W2sNmWN60nEjX9knMNIpLrdNZgmY2ScuHIFnErZjn62AvomB2SYcp1guNqOfgL6SLWeSvmMngJ+2raNngLatvp8SmJknHAFJLuaZ5hyYbgGnCR/lRnSSNdmfwaFNLp+GhWtln3TfGVLG9Yxx2SvAyl+goWsugYVfTYauAYVNRqtfoaj1C180hF5AdUBf6J40S0Q7Rx48Rvspj3WIHg39qTyaB488e+kGXjteDf28GgipNYPFEwHifXbczTW8HinavYgN4N4optYzwCXTKSuO0MLVQce33nvOOob1WP4pPP7exceG3sH6u/cOTCuXONM84Y2YxSl13vz+/hhNNezyknGq8W8b0VkLRBgewfq3zka7xyZ+1cf0EVYe8O0ihZApG+1+HsdmFvTVUeIFkBstbemw7e2F8BsQYimFsBsiaa3Q7RXH9BZe/lHmB+YW1dHeNH5PMxxcGokLlBNrFwXmT4vH85RcD4saHAkXBeZLh+tPE+vHBVNLJtePxRNLF8/H5mucHBqLFDMJT5xPixwJFJozO4TmEYJjr9QlHkcI943V3s/D93TJKaOwx0j3ld7eDSXe3ggllXfHzcgllUfN3vce5tGCb5QEozvRO2/mI5TChISEf0uAK3kQvJAO7U1SxrlEEEuEOUC/a44tTUb5UJL8kLntvEYNTtJt/EYOUnmNkP9LgDlQhKtEC0Q5f6uQAIRomM+o3Qg9aVMd/0rVb5FaWGmoqD3dTwj/ytVRml0vU11aShNR1X+vylNR/2/aVR2P6N09KViIqGioPc9I6V2YMUwTYsoNDR/YZgJJTLtsPUwfYnENCtMNwglMrH1me1gmPUlYrAxCe0lYrAJ7fQxmUyLKDR/MTXEicQ0Tzd8KTAdyaBL9MwCRT/AhAM8kAPwykRJHAH1oM8UoNv8t9RE58PwAzwAPISTADwAhJPzP8CVfMTFCeL4lnyUxZX4CsbhY+dP1l/Ax2DNdSxhbKg4ROdj12PHXEzCLWFsOER1qMx0RGHMOWwsqWDMOSypRG10cBbbx1x3wJPXY8dMwmNf5PqANS+/Bte8DKLPIk9kJwyDvS771Lw2B84iTyQMoGcPow8gDyZMzGYjDybMZg9MoDSrLOl8vvX4qfjoNPd8Lr1vK5aTYMrc3LzTz9nkd2mcKN6TbN9glsvP2eRrnNB3vdGf2Lxr5M9127xrzHWd5NOXk2De3CvKbJJs35TL3GMqhYL9YDmUuDntGtW/SFFKrIA5YYW6OfyU1r9ISawZUe4arb3sSkjVU73sStRTrkkZ/mA5uDmBlYRhhbr9lDg5gEfdeh/5s0IVZnlDGVRltsfeFh9FQfl7s0EZVLXHemdmescaZLVXQWUbZLVDZcZWeXkf+UMV37JGHkVBebMW+9/mGrAvk9DSPXSkHGwdhc39Gjwu59KRsNMcbB3N/aSEdaX8bHXMHR2EbHXMHYT9HKWyL5PQPRrQ5izn0rHTPpIYPKjZtv2isllEhpw4nhdqJKpZtD2w/dqinjieaySEFEaGJDhGapyfFDhGapwUJpyH2Lb9slmooT61PbDZolr8qqd1xdj4e7qblu1L6iuAc0uvZ3kWEE76yEnqK3BL7oOX70vql3ErSILrl3FLgksq7I5ObfKxBwolTiXyjQqxbwa32hOdEU/Lv8yqgvRhJ9yqp8mwWyZ2PNWC9GHfqqgmzKiq9M3eYoMk9s3egiSoYKsQfU0xGcAvqUfvarmwDcrlFitqFYxVdiCouUHaRiivuyoiFhR3jGlVM/E2O1ZTYuGvn0QtMX/eQfLiOzJhVTdTaxWMdSAqVhYWFHdoVSKOKYeuNB/gEle+7R6JQlcBXnmvvB+EVuI2E4pCV115HQHuHnlB715ViQJB716JAnpVHTYf4Fa+rxCHHIRWNhO/465ijF6aSCzUShhDf0CIAlt4/465BLOHnTxR2uwtl23jZUN7QBhbiH4AQxhbfAB7iEJuJOwTZiTftckkwMNHGZoItKeFdwEURk6DfWNkpvK8tW8oiPMBl7nv8lTYQ9j+7m74yWX8wkaVPTALUz+Jqfo/Vk7xtEdWGXxikyaFN9yOIk1ZVT/Kh4dubzVW2j+iSci4f2rwmk4BsbfF37mS6tr1HZ3lzfiMm+vNSShXgluxsEpscDoSia2yBu6cS/m11uPxc72bbseRdG4/AHcve8GkTVP78hyoOj2ze3GHlG7d8fMyDSj9XLtafdHxc6eblG47rVoT6DL9XBJI87w6PU37LxQf0P1z5rtMKZxGq4gi4jYLYS6eOJsD/IxCqYgmQitrDpaYIx4hO79vJvQT8NsdATY7i3iOIx6OOCs+mwMWYfrr4NPIHs09cRbnqkJ7s2vLWvCdDN88YOsz2t7d6ADt0j/gc6nQUn7QwZBFxvjj83DL3Br/PYBMr7VTU7GxJQEFpW6e3CD4tm3bFDJwwkKcjm1K0lcIuwtlvsXglrwuGE0STqjLdwqbriUYxWD+lrwKDptNSLLLd1KIzRe7C25KSAnvi8+Okg/LTomPkg8I77KvH6W/hrTk6QvIjo8Pj1IP5bKmpL+ftA+IUsnui48P/5K0rwalpL+lpq+ftOSyH5ymvIjfZFx0mo1ptFJ7NDOsJcsz8f2tW6Zo3ESUv3ycyrZeG5+OdBl8fJzGpEiUv0vsreXdszsxVhuKbhm/ntQADQ3AFSC0F28FqjYVYQOnLhXG7bxBIuOqb2MFoRYnFdXtriHjHEYiDSAUDQCg1xXVv98Y+mYP0SJu/LMpa1xPsxXQ51TKdvRHqvXUdvQT0MSVK8A0GSPj1edTavQU0LY14CQ5w5QLw/DTtlXKZ/QU6wTDNTkgw5Qg2dUUI+OEK9OoaDUopNH1SPETjDkmex26Nvv7q8yQRmj1M8Q1qKjRi26BqA74E8Xos9EoZNU1qFvasLbsm+YrjsgLGKVu4ZMnlUezBsG7sRMhtca7sYdHYDftaefAi99VswehsYbHOxlaqLpkInXdrN+ee6BgOkjNwGv34Il/J8R6BrgZxBPd39+7qB7DJ52aN7SBceUaZ8dR3zjw+M57TjJeDaO5nlXReOfYO1D/zpvfxx+jKL3ef+fO8djYO1BrgQAr5n0rIiJ9qx2mVbQAvTUdRrQAYqsuwtrL3L/6gL0dorUAZks0wovO/8DcujoLQjS9tb0AZpquOsLf68Dcyz/CvPqAztr0efloYuW6yGjleeK6yHT5I3GB4mGOg1P5yHSlaGL5+pFCY47zYYEj2fT6eeWoaGJBgyNxjoLzYWIu8YGDU2OBvrnao8zjGPHDo7nsGPG+2nD8hXKfwDRK2ePeA7Gs+ricUpAgav/FdPr+uNnDA7GsMXUc/nnoniaSYHzfNErwhVnSKJcH2qmtF1qSx6mt2ShoJReSiOh3ATK3GbqNx8hJBRKIaIEo93eo2UkSOreNxxfod4UIcoEokmiF6HcBKBfyLUpjuutfqaPrbfpfqTJKA6kvFR3zGaVNo7JLaTrq/ym1AxMFve8ZqvL/rUtDaTqv4xkJMxUFvRUTCf0ZpaMvaYetD8NMKJHPbAdDKJGJraGh+SuGaVpEp4/JLBGDTWjhS4FJJKZ5uo1JaMesLxGDWWG6gelLJKaLqSFmWkSh+YEcgP8BJhzgpSY6pwDd5r9nFijqSAZdopz/AQbgASCcVzAO56MsrsTgIZwchh/gAagHfVYmSuIIEMe3rOQjLk5DxSFqrmMJY6pDZW4JY8MhAj4GGzt/sv4laqMDY85hSR77Ir8eO2YSYWNJpSMKY87mYhI+H7seO7oDnoSz2D7mIjthYBB9FnkAPXtwFnkiYTW45tUHrHn5e2ACHXkwYTbnc+lNxUenuWFiNht9AHkw5rU5GOx12afzrcenWWVJ579L4+Sdfs4mhL7rfc4mX+NT5uZ+W7GcBOskn97mXWOu5h5TkWT7plwjf66L/sTmXQazXEbxnmT7XlFmu5wE8+aKUmJt16j+Rc2Icrf+RUpiocTNKRTsB8tyTcroZVeinsTJAQwr1O2nQqqe0mjtZVfN4acEzAkr1AmsJPQHy8HNKrM9NssbyqDWOzMLyqCqPZ8Vqjjq1vvIM7bK2yCrHSq12P/2KArKm70KKtM71iCryt+b9bb4KAr4ljXK+8gfqihs7qcj5WDrJyWs42DraO6Elu4x14B9meznKGWrY+4g9pHEYDmXjp3u6CAs5WerY46EndbgcTmX0YA2l32ZhO68UCMhMuTE8SGkMPLE8VwjF5XN4kHNtu0w4TzEMVLjpNXiV63tgc0W4/ykMCTBMVLt1xZVzaLtgUIN9cG27ZfNAZxbsmxfUl9yH7xMUl+BW9/T3TytK8bGXFJhX7+MWxKIfTNwKpFvVFtBEnxfUr+McNJHfj3Ls4A9UChxdGqTjzvhVmVWFaQPRTVhFqQP+1Z4Wv691Z7ojEEFW7Vv9hYkbVAuP3pXy4UWGyRBVaVv9rHjqT5Nht0yAH5JhehrislCed1FzQ3SNpoSC5+Jt9mxrLIDsVhRq2CrupmSF9+RCRJxTLGguEOr+fMOev0kaoljTKtSEbGguFGxslirYKwDCvDKa/dIFLrrCHBXFLrqype48j10pfkA0KvqCHr3ShT4HXflILSymapKFPDIC3r3EreZeOX9ILR9hTi0+QC38hTYwsMY+gNCbBsvi9Jmb7lioVYSY/TSRNhDFBrC2OIDytBESCYBHj5C9AMY2gPC2D3s5Pl3zCWYI/mudSNhnzCV560d7BsjM/Z3d5Onwh7CoDByoj0tvAtM1f+BWZj6SeF2FBGbNCm8NqrswU8u4xe4zH1/Q0GcD7LK4LNyiqc9EU1Cfqux0v5U166/Lf7OlT48dGvKqvpR3IqFbU5CuRKvtR43cOdcymfcXO/oLG/GdAqIxf1Tg9dIbJVVYoPTkQ=="
  ];

  // rex/src/hongguo-local/player-hash.js
  function checksum(bytes2) {
    let state = 539100192;
    for (let index = 0; index < 12; index++) {
      const shifted = state >>> (index % 2 ? 5 : 3) ^ state;
      state = ((index % 2 ? ~(bytes2[index] | state << 11) : bytes2[index] ^ state << 7) ^ shifted) >>> 0;
    }
    return ((state | 36) ^ 16777216) >>> 0;
  }
  var B0K = [
    3954593711,
    128638146,
    3476129727,
    3759225087,
    1829502207,
    1513137086,
    3021657656,
    873991864,
    4063488879,
    2980414668,
    3435335111,
    1204935505,
    3579204574,
    1890078625,
    1464286226,
    4151247496,
    738688778,
    3658336976,
    4223168364,
    4257533696,
    1753874957,
    3866543782,
    2362848139,
    440175886,
    3437801579,
    1792077067,
    2689738519,
    3698437251,
    579197809,
    3585400230,
    1936688720,
    1700802668,
    1635574438,
    3827515774,
    172024131,
    1414414386,
    2296380202,
    1902910176,
    1279687304,
    95566771,
    3788552294,
    3131301048,
    2922607827,
    3275233872,
    386070363,
    4268598120,
    4038381384,
    1309670328,
    1923797261,
    650459709,
    4072464630,
    3025499521,
    1243971549,
    2352054946,
    2869640070,
    1029569300,
    1326462516,
    3548074711,
    1146027798,
    3943314385,
    1822977902,
    2640807,
    137919738,
    1605596550
  ];
  function hashFamily0(q, b, t, variant) {
    const config = family0Configs[variant];
    const ts = u323(t);
    const base = config.base;
    const c = base + t >>> 0;
    const k = B0K.map((x) => ror(x, c + 1));
    const pad = Uint8Array.from(
      [250, 69, 97, 215],
      (x) => x * 257 >>> (c + 2 & 7)
    );
    const start = [
      2059030472,
      1729520903,
      1677982208,
      873419055,
      984304912,
      3005047866,
      2874125293,
      2152413264
    ].map((x) => ror(x, c));
    const input = concat(q, b, ts, pad, hexBytes("00000000000001a0"));
    const w = Array.from({ length: 16 }, (_, i) => read32(input, i * 4, false));
    for (let i = 0; i < 112; i++) {
      const a = w[i + 1], b2 = w[i + 14];
      w.push(
        w[i] + w[i + 9] + ((rol(a, 14) ^ rol(a, 25) ^ a >>> 3) >>> 0) + ((rol(b2, 13) ^ rol(b2, 15) ^ b2 >>> 10) >>> 0) >>> 0
      );
    }
    let state = start.slice();
    const source = config.source;
    for (let i = 0; i < config.rounds; i++) {
      const a = state[source.a], b2 = state[source.b], c2 = state[source.c];
      const d = state[source.d], e = state[source.e], f = state[source.f];
      const g = state[source.g], h = state[source.h];
      const choose = ((g ^ f) & e ^ g) >>> 0;
      const sigma1 = (rol(e, 26) ^ rol(e, 21) ^ rol(e, 7)) >>> 0;
      const first = w[base + i & 127] + choose + sigma1 + k[base + i & 63] + h >>> 0;
      const sigma0 = (rol(a, 30) ^ rol(a, 19) ^ rol(a, 10)) >>> 0;
      const majority = (a & b2 | (a | b2) & c2) >>> 0;
      state = [state[7], ...state.slice(0, 7)];
      state[config.destination.a] = sigma0 + majority + first >>> 0;
      state[config.destination.e] = d + first >>> 0;
    }
    const all = concat(...state.map((x, i) => u323(x + start[i] >>> 0, false)));
    const ret = all.slice(0, 16).map((x, i) => x ^ all[i + 16]);
    return concat(ret, u323(checksum(ret)));
  }
  var family1RoundConstants = [
    0x87aeea5dab37cd6bn,
    0x7ff48becb4f54087n,
    0xb0724c06706bbd5dn,
    0x1fe5dfb1143e328dn,
    0x1a2331d00af4f1f2n,
    0xcaff7131bb1e71ban,
    0x33385e1042752218n,
    0xff01ed65d4a441fbn,
    0xadb1ec8828c80e8n,
    0x62475d12f4e06fe7n,
    0xbd0b238da4fe72n
  ];
  var family1Tables = [];
  function hashFamily1(queryHash, bodyHash, time, variant) {
    const config = family1Configs[variant];
    if (!family1Tables[variant]) {
      const bytes2 = decode64(family1TableBase64[variant]);
      family1Tables[variant] = new DataView(bytes2.buffer, bytes2.byteOffset, bytes2.byteLength);
    }
    const table = family1Tables[variant];
    const rotation = config.baseLow6 + time;
    const initial = ror64(BigInt(time), rotation);
    const keys = family1RoundConstants.map((value) => ror64(value, rotation + 1));
    function round(words2, start) {
      let result2 = 0n;
      for (let index = 0; index < 8; index++) {
        const value = Number(words2[start + index & 7] >> BigInt(56 - index * 8) & 255n);
        result2 ^= table.getBigUint64(index * 2048 + value * 8, true);
      }
      return result2;
    }
    function compress(source2, chaining2) {
      let keyState = chaining2.slice();
      let state = config.order.map((sourceIndex, index) => source2[sourceIndex] ^ chaining2[index]);
      for (let iteration = 0; iteration < 10; iteration++) {
        const nextKey = keyState.map((_, index) => round(keyState, index));
        nextKey[7] ^= keys[iteration + 1];
        state = state.map((_, index) => round(state, index) ^ nextKey[index]);
        keyState = nextKey;
      }
      return state;
    }
    const input = new Uint8Array(64);
    input.set(queryHash);
    input.set(bodyHash, 32);
    input.set(u323(time), 48);
    input[52] = 128;
    const source = Array.from({ length: 8 }, (_, index) => read64(input, index * 8, false));
    const firstState = compress(source, Array(8).fill(initial));
    const chaining = source.map((value, index) => firstState[8 - index & 7] ^ initial ^ value);
    const lastBlock = [0n, 0n, 0n, 0n, 0n, 0n, 0n, 416n];
    const secondInitial = [4, 3, 2, 1, 0, 7, 6, 5].map((index) => chaining[index]);
    const secondState = compress(lastBlock, secondInitial);
    const words = [
      secondState[7] ^ chaining[1],
      secondState[6] ^ chaining[2],
      secondState[5] ^ chaining[3],
      secondState[4] ^ chaining[4],
      secondState[3] ^ chaining[5],
      secondState[2] ^ chaining[6],
      secondState[1] ^ chaining[7] ^ 416n,
      secondState[0] ^ chaining[0]
    ];
    const selected = new Uint8Array(32);
    for (let index = 0; index < 8; index++) {
      const value = words[7 - index];
      for (const [column, byte] of [1, 3, 5, 6].entries()) {
        selected[index * 4 + column] = Number(value >> BigInt(byte * 8) & 255n);
      }
    }
    const result = selected.slice(0, 16).map((value, index) => value ^ selected[index + 16]);
    return concat(result, u323(checksum(result)));
  }
  function hashFamily2(queryHash, bodyHash, time, variant) {
    const config = family2Configs[variant];
    const rotation = config.baseLow5 + time;
    const keys = SV2.map((value) => ror(value, rotation + 1));
    const start = [2044785403, 3367314800, 3955423437, 2081443219].map((value) => ror(value, rotation));
    const end = [431900774, 3898181300, 3785044590, 1909577684].map((value) => ror(value, rotation + 6));
    const pad = Uint8Array.from([132, 150, 119, 157, 212, 21, 11, 248], (value) => value * 257 >>> (rotation + 5 & 7) & 255);
    const input = concat(queryHash, bodyHash, u323(time), pad, hexBytes("a0010000"));
    const shifts = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];
    let [a, b, c, d] = start;
    for (let index = 0; index < 64; index++) {
      const group = index >>> 4;
      const mixed = group === 0 ? b & c | ~b & d : group === 1 ? b & d | c & ~d : group === 2 ? b ^ c ^ d : c ^ (b | ~d);
      const value = b + rol(a + mixed + read32(input, config.orders[index] * 4) + keys[index] >>> 0, shifts[group][index & 3]) >>> 0;
      [a, b, c, d] = [d, value, b, c];
    }
    const result = concat(...[a, b, c, d].map((value, index) => u323((value + start[index] ^ end[index]) >>> 0)));
    return concat(result, u323(checksum(result)));
  }
  function hashF13(queryHash, bodyHash, timestamp, selector) {
    if (queryHash.length !== 32 || bodyHash.length !== 16) {
      throw new RangeError("F13 requires a 32-byte query hash and a 16-byte body hash");
    }
    if (!Number.isInteger(selector) || selector < 0 || selector > 15) {
      throw new RangeError("F13 selector must be an integer from 0 to 15");
    }
    const variant = Math.floor(selector / 3);
    const time = timestamp >>> 0;
    switch (selector % 3) {
      case 0:
        return hashFamily0(queryHash, bodyHash, time, variant);
      case 1:
        return hashFamily1(queryHash, bodyHash, time, variant);
      default:
        return hashFamily2(queryHash, bodyHash, time, variant);
    }
  }

  // rex/src/runtime/protocol/crypto.js
  var rotl = (x, n) => (x << n | x >>> 32 - n) >>> 0;
  var add = (...values) => values.reduce((a, b) => a + b >>> 0, 0);
  var bytes = (value) => {
    if (typeof value === "string") return new TextEncoder().encode(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const tag = Object.prototype.toString.call(value);
    if (tag === "[object ArrayBuffer]" || tag === "[object SharedArrayBuffer]") return new Uint8Array(value);
    throw new TypeError("bytes() expects a string, ArrayBuffer or ArrayBufferView");
  };
  var hex = (value) => Array.from(value, (x) => x.toString(16).padStart(2, "0")).join("");
  function md5(input) {
    const data = bytes(input);
    const bitLength = data.length * 8;
    const paddedLength = data.length + 9 + 63 >> 6 << 6;
    const buffer = new Uint8Array(paddedLength);
    buffer.set(data);
    buffer[data.length] = 128;
    const view = new DataView(buffer.buffer);
    view.setUint32(paddedLength - 8, bitLength >>> 0, true);
    view.setUint32(paddedLength - 4, Math.floor(bitLength / 4294967296), true);
    let a0 = 1732584193;
    let b0 = 4023233417;
    let c0 = 2562383102;
    let d0 = 271733878;
    const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    const constants = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
    for (let offset = 0; offset < paddedLength; offset += 64) {
      const m = Array.from({ length: 16 }, (_, i) => view.getUint32(offset + i * 4, true));
      let a = a0;
      let b = b0;
      let c = c0;
      let d = d0;
      for (let i = 0; i < 64; i += 1) {
        let f;
        let g;
        if (i < 16) {
          f = b & c | ~b & d;
          g = i;
        } else if (i < 32) {
          f = d & b | ~d & c;
          g = 5 * i + 1 & 15;
        } else if (i < 48) {
          f = b ^ c ^ d;
          g = 3 * i + 5 & 15;
        } else {
          f = c ^ (b | ~d);
          g = 7 * i & 15;
        }
        const next = add(a, f, constants[i], m[g]);
        a = d;
        d = c;
        c = b;
        b = add(b, rotl(next, shifts[(i >> 4) * 4 + (i & 3)]));
      }
      a0 = add(a0, a);
      b0 = add(b0, b);
      c0 = add(c0, c);
      d0 = add(d0, d);
    }
    const out = new Uint8Array(16);
    const result = new DataView(out.buffer);
    result.setUint32(0, a0, true);
    result.setUint32(4, b0, true);
    result.setUint32(8, c0, true);
    result.setUint32(12, d0, true);
    return out;
  }
  function sm3(input) {
    const data = bytes(input);
    const bitLength = data.length * 8;
    const paddedLength = data.length + 9 + 63 >> 6 << 6;
    const buffer = new Uint8Array(paddedLength);
    buffer.set(data);
    buffer[data.length] = 128;
    const view = new DataView(buffer.buffer);
    view.setUint32(paddedLength - 4, bitLength >>> 0, false);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 4294967296), false);
    let v = [1937774191, 1226093241, 388252375, 3666478592, 2842636476, 372324522, 3817729613, 2969243214];
    const p0 = (x) => x ^ rotl(x, 9) ^ rotl(x, 17);
    const p1 = (x) => x ^ rotl(x, 15) ^ rotl(x, 23);
    for (let off = 0; off < paddedLength; off += 64) {
      const w = new Array(68);
      for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false);
      for (let j = 16; j < 68; j += 1) w[j] = (p1(w[j - 16] ^ w[j - 9] ^ rotl(w[j - 3], 15)) ^ rotl(w[j - 13], 7) ^ w[j - 6]) >>> 0;
      let [a, b, c, d, e, f, g, h] = v;
      for (let j = 0; j < 64; j += 1) {
        const tj = j < 16 ? 2043430169 : 2055708042;
        const ss1 = rotl(add(rotl(a, 12), e, rotl(tj, j)), 7);
        const ss2 = ss1 ^ rotl(a, 12);
        const ff = j < 16 ? a ^ b ^ c : a & b | a & c | b & c;
        const gg = j < 16 ? e ^ f ^ g : e & f | ~e & g;
        const tt1 = add(ff, d, ss2, w[j] ^ w[j + 4]);
        const tt2 = add(gg, h, ss1, w[j]);
        d = c;
        c = rotl(b, 9);
        b = a;
        a = tt1;
        h = g;
        g = rotl(f, 19);
        f = e;
        e = p0(tt2);
      }
      v = v.map((x, i) => (x ^ [a, b, c, d, e, f, g, h][i]) >>> 0);
    }
    const out = new Uint8Array(32);
    const result = new DataView(out.buffer);
    v.forEach((x, i) => result.setUint32(i * 4, x, false));
    return out;
  }
  async function aesCbcDecrypt(input, key2, iv) {
    const cryptoKey = await crypto.subtle.importKey("raw", bytes(key2), "AES-CBC", false, ["decrypt"]);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: bytes(iv) }, cryptoKey, bytes(input)));
  }
  var toHex = hex;

  // rex/src/hongguo-local/player-signing-data.js
  var sBox = [
    83,
    41,
    15,
    233,
    229,
    31,
    49,
    111,
    144,
    247,
    74,
    126,
    3,
    77,
    54,
    119,
    132,
    171,
    73,
    35,
    124,
    208,
    19,
    92,
    220,
    99,
    44,
    50,
    47,
    211,
    190,
    14,
    38,
    36,
    164,
    23,
    236,
    217,
    21,
    26,
    127,
    246,
    79,
    96,
    115,
    10,
    135,
    249,
    68,
    94,
    198,
    173,
    162,
    248,
    101,
    210,
    43,
    105,
    108,
    65,
    136,
    242,
    76,
    13,
    243,
    123,
    117,
    81,
    11,
    147,
    159,
    107,
    194,
    254,
    104,
    131,
    230,
    139,
    200,
    199,
    34,
    24,
    27,
    160,
    189,
    176,
    140,
    152,
    113,
    181,
    12,
    154,
    22,
    180,
    110,
    234,
    142,
    237,
    32,
    186,
    75,
    138,
    20,
    224,
    252,
    241,
    70,
    141,
    187,
    239,
    5,
    169,
    62,
    90,
    157,
    125,
    207,
    6,
    137,
    134,
    53,
    193,
    253,
    153,
    245,
    222,
    40,
    122,
    128,
    197,
    148,
    218,
    170,
    177,
    155,
    98,
    121,
    251,
    215,
    80,
    112,
    203,
    82,
    235,
    37,
    85,
    196,
    86,
    227,
    158,
    120,
    57,
    133,
    56,
    116,
    226,
    240,
    1,
    58,
    192,
    182,
    71,
    66,
    216,
    202,
    16,
    228,
    183,
    156,
    149,
    93,
    232,
    184,
    67,
    206,
    78,
    212,
    100,
    166,
    167,
    46,
    213,
    8,
    9,
    28,
    146,
    231,
    179,
    238,
    221,
    30,
    29,
    209,
    42,
    250,
    195,
    33,
    97,
    143,
    163,
    214,
    95,
    145,
    103,
    201,
    130,
    244,
    61,
    102,
    165,
    60,
    106,
    25,
    151,
    88,
    91,
    52,
    109,
    191,
    150,
    114,
    255,
    55,
    205,
    188,
    7,
    59,
    45,
    174,
    17,
    69,
    51,
    4,
    223,
    0,
    129,
    84,
    118,
    178,
    161,
    63,
    204,
    219,
    48,
    185,
    87,
    168,
    172,
    175,
    225,
    39,
    64,
    2,
    72,
    89,
    18,
    56,
    146,
    37,
    99,
    227,
    100,
    6,
    211,
    122,
    36,
    16,
    11,
    121,
    2,
    160,
    40,
    4,
    78,
    33,
    132,
    83,
    194,
    163,
    153,
    25,
    156,
    157,
    19,
    220,
    64,
    197,
    91,
    166,
    126,
    80,
    34,
    115,
    133,
    14,
    189,
    193,
    162,
    226,
    24,
    139,
    143,
    45,
    158,
    60,
    185,
    9,
    184,
    196,
    106,
    42,
    159,
    74,
    109,
    217,
    48,
    7,
    234,
    250,
    101,
    183,
    179,
    168,
    129,
    170,
    144,
    140,
    199,
    79,
    10,
    215,
    107,
    187,
    181,
    134,
    23,
    195,
    112,
    18,
    202,
    5,
    164,
    105,
    253,
    68,
    230,
    46,
    236,
    241,
    228,
    39,
    44,
    232,
    96,
    192,
    174,
    94,
    173,
    249,
    155,
    32,
    216,
    240,
    35,
    65,
    116,
    0,
    111,
    63,
    17,
    13,
    118,
    87,
    208,
    22,
    69,
    212,
    239,
    248,
    247,
    20,
    113,
    203,
    254,
    28,
    178,
    245,
    38,
    72,
    114,
    123,
    243,
    201,
    222,
    85,
    21,
    62,
    3,
    27,
    77,
    97,
    117,
    125,
    182,
    61,
    191,
    119,
    130,
    238,
    175,
    233,
    1,
    138,
    136,
    145,
    54,
    47,
    177,
    71,
    89,
    172,
    50,
    186,
    176,
    59,
    52,
    154,
    235,
    90,
    55,
    124,
    81,
    86,
    190,
    76,
    141,
    251,
    225,
    58,
    104,
    75,
    218,
    57,
    207,
    131,
    102,
    151,
    200,
    148,
    84,
    95,
    224,
    242,
    73,
    26,
    206,
    169,
    252,
    98,
    82,
    244,
    255,
    30,
    15,
    231,
    43,
    210,
    223,
    110,
    103,
    167,
    246,
    53,
    229,
    188,
    198,
    209,
    165,
    221,
    149,
    29,
    137,
    150,
    8,
    135,
    161,
    142,
    180,
    12,
    120,
    92,
    219,
    31,
    128,
    237,
    66,
    41,
    147,
    51,
    171,
    152,
    205,
    214,
    127,
    49,
    108,
    213,
    67,
    70,
    88,
    93,
    204,
    215,
    89,
    251,
    114,
    39,
    137,
    176,
    136,
    7,
    204,
    15,
    218,
    41,
    63,
    126,
    94,
    24,
    25,
    187,
    3,
    83,
    81,
    112,
    32,
    179,
    29,
    61,
    0,
    55,
    73,
    82,
    190,
    162,
    196,
    33,
    232,
    98,
    4,
    10,
    158,
    200,
    146,
    160,
    91,
    38,
    107,
    122,
    13,
    12,
    195,
    22,
    244,
    131,
    184,
    26,
    243,
    151,
    21,
    101,
    127,
    254,
    50,
    173,
    141,
    224,
    193,
    48,
    119,
    100,
    96,
    53,
    35,
    110,
    229,
    54,
    62,
    95,
    144,
    14,
    154,
    124,
    248,
    80,
    168,
    28,
    217,
    150,
    11,
    109,
    247,
    51,
    23,
    34,
    111,
    153,
    234,
    166,
    255,
    241,
    92,
    236,
    52,
    172,
    185,
    130,
    70,
    99,
    155,
    145,
    138,
    178,
    133,
    20,
    102,
    167,
    205,
    252,
    74,
    209,
    181,
    44,
    42,
    233,
    90,
    88,
    211,
    115,
    78,
    71,
    221,
    213,
    183,
    86,
    1,
    147,
    246,
    68,
    239,
    156,
    64,
    139,
    125,
    238,
    57,
    180,
    214,
    170,
    191,
    77,
    231,
    97,
    227,
    37,
    45,
    76,
    123,
    163,
    132,
    49,
    135,
    116,
    93,
    85,
    230,
    165,
    219,
    5,
    212,
    43,
    69,
    202,
    237,
    67,
    192,
    197,
    208,
    182,
    75,
    250,
    157,
    148,
    164,
    169,
    216,
    242,
    240,
    225,
    161,
    8,
    220,
    253,
    40,
    143,
    210,
    188,
    31,
    199,
    189,
    103,
    84,
    18,
    19,
    129,
    105,
    203,
    9,
    36,
    152,
    117,
    186,
    59,
    104,
    207,
    177,
    17,
    128,
    175,
    174,
    16,
    79,
    201,
    120,
    149,
    113,
    198,
    223,
    206,
    2,
    65,
    56,
    134,
    121,
    106,
    226,
    30,
    60,
    72,
    140,
    194,
    27,
    159,
    66,
    58,
    6,
    108,
    46,
    171,
    249,
    142,
    47,
    222,
    235,
    87,
    118,
    228,
    245,
    208,
    154,
    81,
    91,
    165,
    140,
    187,
    171,
    62,
    55,
    176,
    159,
    212,
    246,
    217,
    36,
    77,
    248,
    5,
    18,
    232,
    76,
    215,
    149,
    107,
    227,
    1,
    207,
    100,
    241,
    66,
    157,
    88,
    87,
    124,
    194,
    65,
    243,
    162,
    198,
    85,
    20,
    79,
    129,
    170,
    249,
    90,
    78,
    16,
    141,
    168,
    148,
    179,
    137,
    112,
    86,
    26,
    233,
    0,
    38,
    25,
    251,
    186,
    201,
    31,
    169,
    34,
    237,
    32,
    43,
    252,
    98,
    203,
    8,
    224,
    222,
    42,
    127,
    54,
    49,
    67,
    95,
    139,
    71,
    200,
    163,
    197,
    99,
    180,
    219,
    64,
    113,
    206,
    116,
    196,
    109,
    166,
    250,
    105,
    106,
    158,
    40,
    45,
    30,
    130,
    93,
    102,
    59,
    147,
    191,
    213,
    108,
    72,
    220,
    225,
    136,
    75,
    177,
    15,
    204,
    234,
    6,
    57,
    41,
    247,
    70,
    68,
    63,
    216,
    48,
    164,
    35,
    46,
    83,
    218,
    33,
    161,
    242,
    209,
    189,
    254,
    188,
    58,
    2,
    193,
    10,
    27,
    138,
    211,
    29,
    4,
    253,
    97,
    101,
    144,
    210,
    114,
    172,
    115,
    126,
    152,
    235,
    51,
    175,
    96,
    82,
    135,
    22,
    190,
    231,
    142,
    192,
    238,
    134,
    153,
    3,
    17,
    119,
    39,
    125,
    156,
    255,
    50,
    84,
    44,
    103,
    202,
    245,
    244,
    69,
    145,
    104,
    19,
    53,
    174,
    14,
    23,
    143,
    52,
    9,
    167,
    128,
    61,
    184,
    56,
    146,
    221,
    229,
    185,
    183,
    240,
    199,
    80,
    226,
    74,
    239,
    7,
    123,
    173,
    214,
    120,
    160,
    155,
    133,
    11,
    132,
    236,
    21,
    151,
    228,
    150,
    60,
    181,
    230,
    117,
    223,
    28,
    13,
    111,
    182,
    24,
    73,
    110,
    205,
    118,
    195,
    92,
    121,
    131,
    37,
    89,
    12,
    47,
    178,
    122,
    94
  ];
  var cipherInitials = [3149258354, 3563294043, 2460350267, 2314772937];
  var cipherPermutations = [[2, 0, 3, 1], [1, 3, 2, 0], [3, 2, 1, 0], [2, 3, 1, 0]];
  var cipherOrders = [
    [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
    [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
    [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
    [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7]
  ];

  // rex/src/hongguo-local/player-signing.js
  var random = (lo, hi) => lo + crypto.getRandomValues(new Uint32Array(1))[0] % (hi - lo + 1);
  var rotate8 = (x, n) => (x << n | x >>> 8 - n) & 255;
  function helios(t, r = random(1, 4294967295)) {
    const key2 = utf8(toHex(md5(concat(u323(r), utf8("8662")))));
    let a = read64(key2), b = read64(key2, 8);
    const queue = [read64(key2, 16), read64(key2, 24)], rounds = [a];
    for (let i = 0; i < 34; i++) {
      const x = BigInt.asUintN(64, ror64(b, 8) + a ^ BigInt(i));
      queue.push(x);
      a = BigInt.asUintN(64, x ^ ror64(a, 61));
      rounds.push(a);
      b = queue.shift();
    }
    const src = utf8(`${t}-646637794-8662`), pad = 16 - src.length % 16, input = concat(src, new Uint8Array(pad).fill(pad)), blocks = [u323(r)];
    for (let off = 0; off < input.length; off += 16) {
      let a2 = read64(input, off), b2 = read64(input, off + 8);
      for (let i = 0; i < 34; i++) {
        b2 = BigInt.asUintN(64, rounds[i] ^ a2 + ror64(b2, 8));
        a2 = BigInt.asUintN(64, b2 ^ ror64(a2, 61));
      }
      blocks.push(u64(a2), u64(b2));
    }
    return encode64(concat(...blocks));
  }
  function varint(v) {
    v = BigInt(v);
    const b = [];
    do {
      let x = Number(v & 127n);
      v >>= 7n;
      b.push(x | (v ? 128 : 0));
    } while (v);
    return Uint8Array.from(b);
  }
  function proto(fields) {
    const out = [];
    for (const [n, v, type = "s"] of fields) {
      if (v == null || v === "" || v === 0 && type !== "f" || v.length === 0) continue;
      let wire, data;
      if (type === "i") {
        const x = BigInt(v);
        wire = 0;
        data = varint(x >= 0 ? x * 2n : -x * 2n - 1n);
      } else if (type === "f") {
        wire = 5;
        data = new Uint8Array(4);
        new DataView(data.buffer).setFloat32(0, v, true);
      } else {
        wire = 2;
        const bytes2 = type === "b" ? v : utf8(v);
        data = concat(varint(bytes2.length), bytes2);
      }
      out.push(varint(n * 8 + wire), data);
    }
    return concat(...out);
  }
  function deviceProto(d) {
    const model = d.device_model, brand = d.device_brand;
    return proto([
      [1, 1, "i"],
      [2, 2, "i"],
      [3, "8662"],
      [4, d.device_id],
      [5, d.device_sec_device_token || ""],
      [6, "!noperm!"],
      [7, -888888, "i"],
      [8, -888888, "i"],
      [9, 3, "i"],
      [10, -888888, "i"],
      [11, "!notset!"],
      [12, "Asia/Shanghai,8"],
      [13, "zh_CN"],
      [14, 4, "i"],
      [16, 0, "f"],
      [17, 0, "f"],
      [18, 0, "f"],
      [19, 0, "f"],
      [20, 0, "f"],
      [21, 0, "f"],
      [22, d.os_version],
      [23, 41, "i"],
      [24, 36, "i"],
      [25, d.process_started || Date.now(), "i"],
      [26, d.process_started || Date.now(), "i"],
      [27, d.process_started || Date.now(), "i"],
      [28, Date.now(), "i"],
      [29, -1, "i"],
      [30, model],
      [31, brand],
      [32, model],
      [33, model],
      [34, d.device_manufacturer || brand],
      [35, brand],
      [36, brand],
      [38, 31, "i"]
    ]);
  }
  function medusaProto(query, body, t, d, rng = random, reportTime = t) {
    const q = sm3(query), b = body ? md5(body) : new Uint8Array(16), selector = getIv(getIv(getIv(539167016, q), b), u323(t)) & 15, hash = hashF13(q, b, t, selector);
    const rand = rng(0, 4294967295), launch = rng(100, 120), pid = rng(10001, 12e3);
    const report = proto([
      [1, d.report_time || reportTime, "i"],
      [2, -2, "i"],
      [4, 200, "i"]
    ]);
    const env = proto([
      [1, launch, "i"],
      [2, 247235599, "i"],
      [3, 247235596, "i"],
      [5, 7, "i"],
      [6, "v04.10.03.04-bugfix"],
      [7, pid, "i"],
      [8, d.channel || "update_64"],
      [12, deviceProto(d), "b"],
      [13, report, "b"],
      [14, d.version_name]
    ]);
    const data = proto([
      [1, hexBytes("2d4b4fca49750d433fb5ae2c226dcc56"), "b"],
      [2, 5, "i"],
      [3, rand, "i"],
      [4, "8662"],
      [5, d.device_id],
      [6, "646637794"],
      [7, d.version_name],
      [8, "v04.10.03-ml-android"],
      [9, 67764992, "i"],
      [10, new Uint8Array(8), "b"],
      [12, t, "i"],
      [13, hash, "b"],
      [14, q.slice(0, 6), "b"],
      [
        15,
        proto([
          [1, 305, "i"],
          [2, 4, "i"],
          [3, 694367, "i"],
          [5, 1621072674, "i"]
        ]),
        "b"
      ],
      [16, d.device_sec_device_token || d.sec_device_token || ""],
      [17, t, "i"],
      [20, "none"],
      [21, Number.isInteger(d.field21) && d.field21 > 0 ? d.field21 : 369, "i"],
      [23, env, "b"],
      [
        24,
        '{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}'
      ]
    ]);
    return { data, queryHash: q, bodyHash: hash };
  }
  function scramble(src, key2) {
    const data = new Uint8Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const idx = i * 4 & 28, a = key2[idx], b = key2[idx + 1];
      let x = ~(rotate8(src[i], 4) + a ^ b) & 255;
      x = rotate8(x, 3) + b & 255;
      data[src.length - i - 1] = ~(x ^ a) & 255;
    }
    const last = data.at(-1) ^ data.at(-2), first = data[0];
    data[0] = ~last + data[0];
    data[1] = (data[0] ^ data.at(-1) ^ 254) + data[1];
    data[2] += last - first ^ rotate8(data[1], 3) ^ 2;
    for (let i = 0; i < data.length - 4; i++)
      data[i + 3] += ~(rotate8(data[i + 2], 3) ^ data[i + 1] ^ i + 3);
    data[data.length - 1] ^= data.at(-2);
    let sum = 0;
    for (let i = 1; i < data.length; i++) sum += data[i];
    data[0] = (data[0] ^ data[1]) + sum;
    return data;
  }
  function medusaCipher(data, t) {
    const w = t & 3, sbox2 = sBox.slice(w * 256, w * 256 + 256);
    const con = cipherPermutations[w];
    const order = cipherOrders[w];
    const init = cipherInitials[w];
    const key2 = hexBytes("d4ceeaacf94e63fe4d16cad4aad8aa74"), mk = new Uint8Array(48);
    for (let i = 0; i < 16; i++) mk[i] = u323(init)[i % 4] ^ key2[i];
    let rounds = 8;
    for (let i = 4; i < 12; i++) {
      const idx = 4 * (i - 1);
      let [a, b, c, d] = mk.slice(idx, idx + 4);
      if ((i & 3) === 0)
        [a, b, c, d] = [
          (init >>> (rounds & 24) ^ sbox2[b]) & 255,
          sbox2[c],
          sbox2[d],
          sbox2[a]
        ];
      rounds += 2;
      mk.set(
        [a ^ mk[idx - 12], b ^ mk[idx - 11], c ^ mk[idx - 10], d ^ mk[idx - 9]],
        idx + 4
      );
    }
    const xt = (x) => (x << 1 ^ (x & 128 ? 27 : 0)) & 255;
    function block(input) {
      let s = Array.from(input);
      const add2 = (off, perm) => {
        s = s.map((x, i) => x ^ mk[off + (i & ~3) + (perm ? con[i & 3] : i & 3)]);
      };
      add2(0, true);
      for (let round = 1; round <= 2; round++) {
        s = s.map((x) => sbox2[x]);
        s = s.map((_, i) => s[con[i >>> 2] * 4 + (i & 3)]);
        s = order.map((i) => s[i]);
        if (round === 1) {
          s = s.map((_, i) => s[(i & ~3) + con[i & 3]]);
          for (let col = 0; col < 4; col++) {
            const a = [s[col], s[4 + col], s[8 + col], s[12 + col]], z = a.reduce((v, x) => v ^ x, 0);
            for (let row = 0; row < 4; row++)
              s[row * 4 + col] = a[row] ^ z ^ xt(a[row] ^ a[row + 1 & 3]);
          }
        }
        add2(round * 16, true);
      }
      add2(16, false);
      return Uint8Array.from(s);
    }
    if (data.length < 248) throw new Error("Medusa payload is too short");
    const masks = [64, 32, 8, 16, 4, 128, 2, 1];
    const positions = [1, 7, 3, 6, 2, 0, 4, 5];
    const bits = new Uint8Array(32);
    for (let index = 0; index < 31; index++) {
      for (let bit = 0; bit < 8; bit++) {
        if (data[index * 8 + bit] & masks[bit]) bits[index] |= 1 << positions[bit];
      }
    }
    bits[31] = 1;
    const iv = hexBytes("8c40f9208b4ca8c8d75642919f62030a");
    const b1 = block(bits.slice(0, 16).map((x, i) => x ^ iv[i])), b2 = block(bits.slice(16).map((x, i) => x ^ b1[i])), k = concat(b1, b2), out = data.slice();
    for (let index = 0; index < 31; index++) {
      for (let bit = 0; bit < 8; bit++) {
        const offset = index * 8 + bit;
        out[offset] = out[offset] & ~masks[bit] | (k[index] & 1 << positions[bit] ? masks[bit] : 0);
      }
    }
    return concat(k.slice(-1), out);
  }
  function medusa(query, body, t, d, rng = random, reportTime = t) {
    const p = medusaProto(query, body, t, d, rng, reportTime);
    const hr = rng(0, 4294967295) || rng(1, 4294967295), xr = rng(0, 4294967295) || rng(1, 4294967295);
    const signKey = hexBytes(
      "b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d"
    );
    const key2 = sm3(concat(signKey, u323(hr), signKey));
    const d1 = hr >>> 16 & 255, seed = u323(~((d1 << 11 | hr >>> 24) ^ d1 >>> 5 ^ d1));
    let data = concat(new Uint8Array(8), scramble(p.data, key2)).reverse().map((x, i) => x ^ seed[~i & 3]);
    const hb = u323(hr), check = (p.queryHash[0] & 63) << 14 | 402653185 | (p.bodyHash[0] & 63) << 8;
    data = concat(Uint8Array.of(202), u323(xr), u323(check), data, hb.slice(2));
    data = medusaCipher(data, t);
    const version = concat(
      ...[5, 3394194221, 1124955465, 749647167, 1456237858].map(
        (x) => u323(x ^ t)
      )
    );
    return encode64(concat(version, hb.slice(0, 2), Uint8Array.of(0, 1), data));
  }
  function playerBranch(url, bodyBytes, timestamp) {
    const text = String(url);
    const query = text.slice(text.indexOf("?") + 1);
    const queryHash = sm3(utf8(query));
    const bodyHash = bodyBytes?.length ? md5(bodyBytes) : new Uint8Array(16);
    return getIv(getIv(getIv(539167016, queryHash), bodyHash), u323(timestamp)) & 15;
  }
  function signPlayerHeaders(url, bodyBytes, timestamp, nonce, device) {
    const bytes2 = sm3(nonce);
    let offset = 0;
    const rng = (minimum, maximum) => {
      const value = read32(bytes2, offset);
      offset += 4;
      return minimum + value % (maximum - minimum + 1);
    };
    const text = String(url);
    const query = text.slice(text.indexOf("?") + 1);
    return {
      "X-Khronos": String(timestamp),
      "X-Helios": helios(timestamp, rng(1, 4294967295)),
      "X-Medusa": medusa(query, bodyBytes, timestamp, device, rng)
    };
  }

export { signPlayerHeaders, playerBranch };
