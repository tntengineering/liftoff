use std::collections::BTreeMap;
use std::fmt::Write;
use std::iter::Peekable;
use std::str::Chars;

#[derive(Debug)]
pub enum Value {
    Object(BTreeMap<String, Value>),
    Array(Vec<Value>),
    String(String),
    Number(String),
    Literal(&'static str),
}

impl Value {
    pub fn field(&self, key: &str) -> Option<&Self> {
        let Self::Object(map) = self else { return None };
        map.get(key)
    }

    pub fn array(&self) -> Option<&[Value]> {
        let Self::Array(items) = self else {
            return None;
        };
        Some(items)
    }

    pub fn text(&self) -> Option<&str> {
        let Self::String(s) = self else { return None };
        Some(s)
    }

    pub fn string(&self, key: &str) -> Option<&str> {
        self.field(key)?.text()
    }

    pub fn encode(&self) -> String {
        match self {
            Self::Object(map) => format!(
                "{{{}}}",
                map.iter()
                    .map(|(key, val)| format!("{}:{}", quote(key), val.encode()))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            Self::Array(items) => format!(
                "[{}]",
                items.iter().map(Self::encode).collect::<Vec<_>>().join(",")
            ),
            Self::String(s) => quote(s),
            Self::Number(s) => s.clone(),
            Self::Literal(s) => s.to_string(),
        }
    }
}

pub fn quote(value: &str) -> String {
    let mut result = String::from("\"");
    for ch in value.chars() {
        match ch {
            '"' => result.push_str("\\\""),
            '\\' => result.push_str("\\\\"),
            '\x00'..='\x1f' => write!(result, "\\u{:04x}", ch as u32).unwrap(),
            _ => result.push(ch),
        }
    }
    result.push('"');
    result
}

pub fn parse(raw: &str) -> Option<Value> {
    let mut parser = Parser(raw.chars().peekable());
    let value = parser.value(0)?;
    parser.space();
    parser.0.next().is_none().then_some(value)
}

struct Parser<'a>(Peekable<Chars<'a>>);

impl Parser<'_> {
    fn space(&mut self) {
        while self
            .0
            .next_if(|ch| matches!(*ch, ' ' | '\n' | '\r' | '\t'))
            .is_some()
        {}
    }

    fn take(&mut self, ch: char) -> bool {
        self.0.next_if_eq(&ch).is_some()
    }

    fn value(&mut self, depth: usize) -> Option<Value> {
        if depth > 100 {
            return None;
        }
        self.space();
        match *self.0.peek()? {
            '{' => {
                self.0.next();
                self.space();
                let mut map = BTreeMap::new();
                if !self.take('}') {
                    loop {
                        self.space();
                        let key = self.string()?;
                        self.space();
                        if !self.take(':') || map.insert(key, self.value(depth + 1)?).is_some() {
                            return None;
                        }
                        self.space();
                        if self.take('}') {
                            break;
                        }
                        if !self.take(',') {
                            return None;
                        }
                    }
                }
                Some(Value::Object(map))
            }
            '[' => {
                self.0.next();
                self.space();
                let mut items = Vec::new();
                if !self.take(']') {
                    loop {
                        items.push(self.value(depth + 1)?);
                        self.space();
                        if self.take(']') {
                            break;
                        }
                        if !self.take(',') {
                            return None;
                        }
                    }
                }
                Some(Value::Array(items))
            }
            '"' => Some(Value::String(self.string()?)),
            '-' | '0'..='9' => self.number(),
            ch => {
                let word = match ch {
                    'n' => "null",
                    't' => "true",
                    'f' => "false",
                    _ => return None,
                };
                if word.chars().all(|c| self.take(c)) {
                    Some(Value::Literal(word))
                } else {
                    None
                }
            }
        }
    }

    fn digits(&mut self, out: &mut String) -> Option<()> {
        let before = out.len();
        while let Some(d) = self.0.next_if(char::is_ascii_digit) {
            out.push(d);
        }
        (out.len() > before).then_some(())
    }

    fn number(&mut self) -> Option<Value> {
        let mut out = String::new();
        if self.take('-') {
            out.push('-');
        }
        if self.take('0') {
            out.push('0');
        } else {
            self.digits(&mut out)?;
        }
        if self.take('.') {
            out.push('.');
            self.digits(&mut out)?;
        }
        if self.take('e') || self.take('E') {
            out.push('e');
            if let Some(sign) = self.0.next_if(|ch| matches!(*ch, '+' | '-')) {
                out.push(sign);
            }
            self.digits(&mut out)?;
        }
        Some(Value::Number(out))
    }

    fn hex(&mut self) -> Option<u32> {
        let mut code = 0;
        for _ in 0..4 {
            code = code * 16 + self.0.next()?.to_digit(16)?;
        }
        Some(code)
    }

    fn string(&mut self) -> Option<String> {
        if !self.take('"') {
            return None;
        }
        let mut out = String::new();
        loop {
            match self.0.next()? {
                '"' => return Some(out),
                '\x00'..='\x1f' => return None,
                '\\' => out.push(match self.0.next()? {
                    c @ ('"' | '\\' | '/') => c,
                    'n' => '\n',
                    'r' => '\r',
                    't' => '\t',
                    'b' => '\x08',
                    'f' => '\x0c',
                    'u' => {
                        let mut code = self.hex()?;
                        if (0xd800..=0xdbff).contains(&code) {
                            if !self.take('\\') || !self.take('u') {
                                return None;
                            }
                            let low = self.hex()?;
                            if !(0xdc00..=0xdfff).contains(&low) {
                                return None;
                            }
                            code = 0x10000 + ((code - 0xd800) << 10) + low - 0xdc00;
                        }
                        char::from_u32(code)?
                    }
                    _ => return None,
                }),
                ch => out.push(ch),
            }
        }
    }
}
